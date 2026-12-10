const STORAGE_KEY = "appliedUserScripts";

const RESTRICTED_SCHEMES = new Set([
  "chrome:",
  "edge:",
  "about:",
  "chrome-extension:",
  "moz-extension:",
  "devtools:",
  "view-source:",
  "data:",
  "javascript:",
]);

/**
 * Return true if the URL can be targeted by user scripts.
 */
export function isInjectableUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    if (RESTRICTED_SCHEMES.has(parsed.protocol)) return false;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "file:") {
      return false;
    }
    if (
      parsed.hostname === "chromewebstore.google.com" ||
      (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore"))
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Build a valid Chrome match pattern from a tab URL.
 * mode: "exact" (current URL without hash/port) or "site" (scheme://hostname/*).
 */
export function buildMatchPattern(rawUrl, mode = "site") {
  const parsed = new URL(rawUrl);
  if (parsed.protocol === "file:") {
    return mode === "site" ? "file:///*" : `file://${parsed.pathname}`;
  }
  if (mode === "site") {
    return `${parsed.protocol}//${parsed.hostname}/*`;
  }
  return `${parsed.protocol}//${parsed.hostname}${parsed.pathname}${parsed.search}`;
}

/**
 * Normalize a user-provided URL or match pattern and validate it for chrome.userScripts.
 * Returns { valid: true, pattern } or { valid: false, error }.
 */
export function normalizeAndValidatePattern(rawInput) {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) {
    return { valid: false, error: "Please enter a target URL or match pattern." };
  }
  if (trimmed === "<all_urls>") {
    return { valid: true, pattern: "<all_urls>" };
  }

  // Strip hash fragment if user pasted a full URL with #...
  const withoutHash = trimmed.split("#")[0];

  // Handle file:///... patterns
  if (withoutHash.startsWith("file://")) {
    if (!/^file:\/\/\/.*$/.test(withoutHash)) {
      return { valid: false, error: "File pattern must start with file:///" };
    }
    return { valid: true, pattern: withoutHash };
  }

  const schemeMatch = withoutHash.match(/^(\*|https?):\/\/([^/]+)(\/.*)?$/i);
  if (!schemeMatch) {
    return {
      valid: false,
      error: "Pattern must start with http://, https://, or *:// (e.g. https://example.com/*).",
    };
  }

  const scheme = schemeMatch[1].toLowerCase();
  // Chrome match patterns do not allow port numbers in host; strip :port if present.
  const host = schemeMatch[2].replace(/:\d+$/, "");
  const path = schemeMatch[3] || "/";

  if (!host || (host !== "*" && !/^(\*\.)?[^/*?:]+$/.test(host))) {
    return { valid: false, error: "Invalid host in match pattern." };
  }

  return { valid: true, pattern: `${scheme}://${host}${path}` };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(glob) {
  return escapeRegex(glob).replace(/\\\*/g, ".*");
}

/**
 * Check whether a Chrome match pattern matches a given URL.
 */
export function matchesUrl(pattern, rawUrl) {
  if (!isInjectableUrl(rawUrl)) return false;
  if (pattern === "<all_urls>") return true;

  try {
    const url = new URL(rawUrl);
    if (pattern.startsWith("file://")) {
      if (url.protocol !== "file:") return false;
      const patternPath = pattern.slice("file://".length);
      return new RegExp(`^${globToRegex(patternPath)}$`).test(url.pathname);
    }

    const match = pattern.match(/^(\*|https?):\/\/([^/]+)(\/.*)$/i);
    if (!match) return false;

    const [, pScheme, pHost, pPath] = match;
    const scheme = pScheme.toLowerCase();
    const urlScheme = url.protocol.slice(0, -1);

    if (scheme === "*") {
      if (urlScheme !== "http" && urlScheme !== "https") return false;
    } else if (scheme !== urlScheme) {
      return false;
    }

    if (pHost !== "*") {
      if (pHost.startsWith("*.")) {
        const domain = pHost.slice(2).toLowerCase();
        const hostname = url.hostname.toLowerCase();
        if (hostname !== domain && !hostname.endsWith(`.${domain}`)) {
          return false;
        }
      } else if (pHost.toLowerCase() !== url.hostname.toLowerCase()) {
        return false;
      }
    }

    const targetPath = `${url.pathname}${url.search}`;
    return new RegExp(`^${globToRegex(pPath)}$`).test(targetPath);
  } catch {
    return false;
  }
}

/**
 * Wrap user code in an IIFE so top-level const/let declarations do not collide across scripts.
 */
export function wrapUserScript(code) {
  return `(function () {\n${code}\n})();`;
}

export function deriveScriptName(name, pattern, code) {
  const trimmedName = (name || "").trim();
  if (trimmedName) return trimmedName;

  try {
    const hostMatch = pattern.match(/^[^:]+:\/\/([^/]+)/);
    const host = hostMatch ? hostMatch[1] : pattern;
    const firstLine = code
      .trim()
      .split(/\r?\n/)[0]
      .replace(/\s+/g, " ")
      .slice(0, 36);
    return `${host} — ${firstLine}${code.trim().length > 36 ? "…" : ""}`;
  } catch {
    return pattern;
  }
}

export async function getSavedScripts() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const list = data[STORAGE_KEY];
  return Array.isArray(list) ? list : [];
}

async function saveScripts(scripts) {
  await chrome.storage.local.set({ [STORAGE_KEY]: scripts });
}

export async function isUserScriptsAvailable() {
  try {
    if (typeof chrome === "undefined" || !chrome.userScripts) {
      return false;
    }
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

function toRegisteredScript(entry) {
  return {
    id: entry.id,
    matches: [entry.pattern],
    js: [{ code: wrapUserScript(entry.code) }],
    runAt: "document_idle",
    world: "USER_SCRIPT",
  };
}

/**
 * Synchronize chrome.userScripts registrations with chrome.storage.local.
 */
export async function syncUserScripts() {
  const available = await isUserScriptsAvailable();
  if (!available) {
    return { synced: false, reason: "USER_SCRIPTS_DISABLED" };
  }

  const saved = await getSavedScripts();
  const existing = await chrome.userScripts.getScripts();
  if (existing.length > 0) {
    await chrome.userScripts.unregister({ ids: existing.map((s) => s.id) });
  }

  if (saved.length > 0) {
    const registrations = saved.map(toRegisteredScript);
    try {
      await chrome.userScripts.register(registrations);
    } catch {
      // Register individually so one malformed legacy entry does not block valid scripts.
      for (const reg of registrations) {
        try {
          await chrome.userScripts.register([reg]);
        } catch (err) {
          console.warn(`Failed to register user script ${reg.id}:`, err);
        }
      }
    }
  }

  return { synced: true, count: saved.length };
}

/**
 * Execute JS code immediately in the target tab without reloading.
 */
export async function executeOnTab(tabId, code) {
  const wrapped = wrapUserScript(code);

  if (chrome.userScripts && typeof chrome.userScripts.execute === "function") {
    const results = await chrome.userScripts.execute({
      target: { tabId },
      js: [{ code: wrapped }],
      world: "USER_SCRIPT",
    });
    const failed = results?.find((r) => r && r.error);
    if (failed) {
      throw new Error(failed.error);
    }
    return { warning: null };
  }

  // Fallback for Chromium 120-134 where userScripts.execute does not exist yet.
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: (source) => {
        new Function(source)();
      },
      args: [wrapped],
    });
    return { warning: null };
  } catch (err) {
    return {
      warning:
        "Script saved! Instant apply was blocked on this page (CSP or browser version) — click Apply + Reload to run it.",
      detail: err?.message,
    };
  }
}

/**
 * Save a user script, register it persistently, and either run immediately or reload the tab.
 */
export async function applyScript({ pattern, code, name, tabId, reload }) {
  const trimmedCode = (code || "").trim();
  if (!trimmedCode) {
    throw new Error("Please enter a JavaScript snippet to apply.");
  }

  const normalized = normalizeAndValidatePattern(pattern);
  if (!normalized.valid) {
    throw new Error(normalized.error);
  }

  const available = await isUserScriptsAvailable();
  if (!available) {
    const err = new Error(
      'Enable "Allow user scripts" in Extension Settings to apply custom scripts.'
    );
    err.code = "USER_SCRIPTS_DISABLED";
    throw err;
  }

  const entry = {
    id: `usi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: deriveScriptName(name, normalized.pattern, trimmedCode),
    pattern: normalized.pattern,
    code: trimmedCode,
    createdAt: Date.now(),
  };

  const existing = await getSavedScripts();
  const updated = [entry, ...existing];
  await saveScripts(updated);

  try {
    await chrome.userScripts.register([toRegisteredScript(entry)]);
  } catch (err) {
    // Roll back storage if Chrome rejected the registration (e.g., invalid match pattern).
    await saveScripts(existing);
    throw new Error(err?.message || "Failed to register script.");
  }

  let warning = null;
  if (reload) {
    if (typeof tabId === "number") {
      await chrome.tabs.reload(tabId);
    }
  } else if (typeof tabId === "number") {
    const execRes = await executeOnTab(tabId, trimmedCode);
    warning = execRes.warning;
  }

  return { script: entry, warning };
}

/**
 * Delete a saved script from storage and unregister it from chrome.userScripts.
 */
export async function deleteScript(id) {
  const existing = await getSavedScripts();
  const next = existing.filter((s) => s.id !== id);
  await saveScripts(next);

  const available = await isUserScriptsAvailable();
  if (available) {
    try {
      await chrome.userScripts.unregister({ ids: [id] });
    } catch {
      // Ignore if script was not currently registered.
    }
  }

  return next;
}
