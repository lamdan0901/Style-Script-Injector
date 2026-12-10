import { evaluatePageRules, evaluateUrlRules } from "./engine.js";
import { REDIRECT_RULES } from "./rules.js";

const CACHE_STORAGE_KEY = "redirectCachedHosts";
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 1500;
const LOOP_WINDOW_MS = 3000;
const MAX_REDIRECTS_PER_WINDOW = 5;

const hostCache = new Map();
const recentTabRedirects = new Map();
let cacheLoadPromise = null;

function normalizeHostname(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

async function ensureCacheLoaded() {
  if (!cacheLoadPromise) {
    cacheLoadPromise = chrome.storage.local
      .get(CACHE_STORAGE_KEY)
      .then((data) => {
        const stored = data?.[CACHE_STORAGE_KEY];
        if (stored && typeof stored === "object") {
          const now = Date.now();
          for (const [host, entry] of Object.entries(stored)) {
            if (entry?.ruleId && now - (entry.cachedAt || 0) < DEFAULT_CACHE_TTL_MS) {
              hostCache.set(host.toLowerCase(), entry);
            }
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to load redirect host cache:", err);
      });
  }
  await cacheLoadPromise;
}

function getCachedRuleId(hostname) {
  if (!hostname) return null;
  const entry = hostCache.get(hostname);
  if (!entry) return null;
  if (Date.now() - (entry.cachedAt || 0) >= DEFAULT_CACHE_TTL_MS) {
    hostCache.delete(hostname);
    return null;
  }
  return entry.ruleId;
}

async function cacheHostForRule(hostname, rule) {
  if (!hostname || !rule?.cacheMatchedHost) return;
  const key = hostname.toLowerCase();
  const existing = hostCache.get(key);
  const now = Date.now();
  if (existing && existing.ruleId === rule.id && now - existing.cachedAt < 60 * 60 * 1000) {
    return;
  }

  hostCache.set(key, { ruleId: rule.id, cachedAt: now });
  try {
    const serialized = Object.fromEntries(hostCache.entries());
    await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: serialized });
  } catch (err) {
    console.warn("Failed to persist redirect host cache:", err);
  }
}

/**
 * Prevent duplicate redirect triggers and circuit-break rapid redirect loops per tab.
 */
export function shouldAllowTabRedirect(tabId, fromUrl, toUrl, now = Date.now()) {
  if (typeof tabId !== "number" || tabId < 0) return false;

  const prev = recentTabRedirects.get(tabId);
  if (prev) {
    if (prev.fromUrl === fromUrl && prev.toUrl === toUrl && now - prev.timestamp < DUPLICATE_WINDOW_MS) {
      return false;
    }

    const inWindow = now - prev.windowStart < LOOP_WINDOW_MS;
    const nextCount = inWindow ? prev.count + 1 : 1;
    if (inWindow && nextCount > MAX_REDIRECTS_PER_WINDOW) {
      console.warn(`Redirect loop guard triggered on tab ${tabId} for ${fromUrl}`);
      return false;
    }

    recentTabRedirects.set(tabId, {
      fromUrl,
      toUrl,
      timestamp: now,
      windowStart: inWindow ? prev.windowStart : now,
      count: nextCount,
    });
    return true;
  }

  recentTabRedirects.set(tabId, {
    fromUrl,
    toUrl,
    timestamp: now,
    windowStart: now,
    count: 1,
  });
  return true;
}

async function performTabRedirect(tabId, fromUrl, match) {
  if (!match || !shouldAllowTabRedirect(tabId, fromUrl, match.targetUrl)) {
    return false;
  }

  if (match.via === "headers" && match.rule.cacheMatchedHost) {
    const hostname = normalizeHostname(fromUrl);
    if (hostname) {
      cacheHostForRule(hostname, match.rule);
    }
  }

  try {
    await chrome.tabs.update(tabId, { url: match.targetUrl });
    return true;
  } catch {
    // Tab may have been closed before update ran.
    return false;
  }
}

export async function handleNavigationUrl(tabId, rawUrl, headers = null) {
  if (typeof tabId !== "number" || tabId < 0 || !rawUrl) return false;

  // Fast path: evaluate static URL/header rules synchronously without waiting on storage.
  let match = evaluateUrlRules(REDIRECT_RULES, rawUrl, { headers });
  if (!match) {
    await ensureCacheLoaded();
    const hostname = normalizeHostname(rawUrl);
    const cachedRuleId = getCachedRuleId(hostname);
    if (cachedRuleId) {
      match = evaluateUrlRules(REDIRECT_RULES, rawUrl, { cachedRuleId, headers });
    }
  }

  if (!match) return false;
  return performTabRedirect(tabId, rawUrl, match);
}

export async function handlePageCheck(sender, message) {
  const rawUrl = message?.url;
  const signals = message?.signals;
  if (!rawUrl || !signals) {
    return { redirectUrl: null };
  }

  const match = evaluatePageRules(REDIRECT_RULES, rawUrl, signals);
  if (!match) {
    return { redirectUrl: null };
  }

  const tabId = sender?.tab?.id;
  if (typeof tabId === "number" && !shouldAllowTabRedirect(tabId, rawUrl, match.targetUrl)) {
    return { redirectUrl: null };
  }

  if (match.rule.cacheMatchedHost) {
    const hostname = normalizeHostname(rawUrl);
    if (hostname) {
      await cacheHostForRule(hostname, match.rule);
    }
  }

  return { redirectUrl: match.targetUrl, ruleId: match.rule.id };
}

function isOutermostNavigation(details) {
  if (details.frameId !== 0) return false;
  if (details.frameType && details.frameType !== "outermost_frame") return false;
  if (details.documentLifecycle === "prerender") return false;
  return true;
}

export function registerRedirectListeners() {
  const httpFilter = { url: [{ schemes: ["http", "https"] }] };
  const mainFrameFilter = { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] };

  chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (!isOutermostNavigation(details)) return;
    handleNavigationUrl(details.tabId, details.url);
  }, httpFilter);

  chrome.webNavigation.onCommitted.addListener((details) => {
    if (!isOutermostNavigation(details)) return;
    handleNavigationUrl(details.tabId, details.url);
  }, httpFilter);

  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (!isOutermostNavigation(details)) return;
    handleNavigationUrl(details.tabId, details.url);
  }, httpFilter);

  chrome.webRequest.onBeforeRedirect.addListener((details) => {
    if (details.tabId < 0 || details.documentLifecycle === "prerender") return;
    handleNavigationUrl(details.tabId, details.redirectUrl);
  }, mainFrameFilter);

  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (details.tabId < 0 || details.documentLifecycle === "prerender") return;
      handleNavigationUrl(details.tabId, details.url, details.responseHeaders || null);
    },
    mainFrameFilter,
    ["responseHeaders"]
  );

  chrome.tabs.onRemoved.addListener((tabId) => {
    recentTabRedirects.delete(tabId);
  });
}
