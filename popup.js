import {
  buildMatchPattern,
  getSavedScripts,
  isInjectableUrl,
  isUserScriptsAvailable,
  matchesUrl,
} from "./shared/script-manager.js";

const activeHostEl = document.getElementById("activeHost");
const permissionBanner = document.getElementById("permissionBanner");
const restrictedBanner = document.getElementById("restrictedBanner");
const openSettingsBtn = document.getElementById("openSettingsBtn");
const recheckBtn = document.getElementById("recheckBtn");

const patternInput = document.getElementById("patternInput");
const scopeExactBtn = document.getElementById("scopeExactBtn");
const scopeSiteBtn = document.getElementById("scopeSiteBtn");
const nameInput = document.getElementById("nameInput");
const codeInput = document.getElementById("codeInput");
const applyBtn = document.getElementById("applyBtn");
const applyReloadBtn = document.getElementById("applyReloadBtn");
const statusBanner = document.getElementById("statusBanner");

const scriptsCountEl = document.getElementById("scriptsCount");
const scriptsEmptyEl = document.getElementById("scriptsEmpty");
const scriptsListEl = document.getElementById("scriptsList");

let activeTab = null;
let canInjectActiveTab = false;
let userScriptsReady = typeof chrome !== "undefined" && Boolean(chrome.userScripts);
let currentScope = "site";
const expandedIds = new Set();
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "short",
});

function setStatus(message, type = "success") {
  if (!message) {
    statusBanner.className = "status hidden";
    statusBanner.textContent = "";
    return;
  }
  statusBanner.className = `status status-${type}`;
  statusBanner.textContent = message;
}

function sendBgMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response?.ok) {
        const err = new Error(response?.error || "Operation failed");
        err.code = response?.code || null;
        reject(err);
        return;
      }
      resolve(response);
    });
  });
}

function updateScopeButtons(mode) {
  currentScope = mode;
  scopeExactBtn.classList.toggle("active", mode === "exact");
  scopeSiteBtn.classList.toggle("active", mode === "site");
  if (canInjectActiveTab && activeTab?.url) {
    patternInput.value = buildMatchPattern(activeTab.url, mode);
  }
}

function updateActionState() {
  const applyDisabled = !canInjectActiveTab || !userScriptsReady;
  applyBtn.disabled = applyDisabled;
  applyReloadBtn.disabled = applyDisabled;
  scopeExactBtn.disabled = !canInjectActiveTab;
  scopeSiteBtn.disabled = !canInjectActiveTab;
}

async function refreshPermissionBanner({ syncOnReady = false, checkPromise = null } = {}) {
  userScriptsReady = await (checkPromise || isUserScriptsAvailable());
  permissionBanner.classList.toggle("hidden", userScriptsReady);
  updateActionState();
  if (userScriptsReady && syncOnReady) {
    // Sync only when user explicitly rechecks after enabling the permission.
    sendBgMessage({ type: "SYNC_SCRIPTS" }).catch(() => {});
  }
}

function formatDate(ts) {
  if (!ts) return "";
  try {
    return dateFormatter.format(ts);
  } catch {
    return "";
  }
}

async function renderScripts(preloadedScripts = null) {
  const scripts = preloadedScripts ?? (await getSavedScripts());
  const activeUrl = activeTab?.url || "";

  // Sort scripts matching the current tab first, preserving newest-first order within each group.
  const sorted = [...scripts].sort((a, b) => {
    const aMatch = activeUrl ? matchesUrl(a.pattern, activeUrl) : false;
    const bMatch = activeUrl ? matchesUrl(b.pattern, activeUrl) : false;
    if (aMatch !== bMatch) return aMatch ? -1 : 1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });

  scriptsCountEl.textContent = String(sorted.length);
  scriptsEmptyEl.classList.toggle("hidden", sorted.length > 0);
  scriptsListEl.replaceChildren();

  for (const entry of sorted) {
    const isMatch = activeUrl ? matchesUrl(entry.pattern, activeUrl) : false;
    const isExpanded = expandedIds.has(entry.id);

    const li = document.createElement("li");
    li.className = `script-item${isMatch ? " is-match" : ""}`;

    const top = document.createElement("div");
    top.className = "script-top";

    const meta = document.createElement("div");
    meta.className = "script-meta";

    const nameRow = document.createElement("div");
    nameRow.className = "script-name-row";

    const nameEl = document.createElement("span");
    nameEl.className = "script-name";
    nameEl.textContent = entry.name || entry.pattern;
    nameEl.title = entry.name || entry.pattern;
    nameRow.appendChild(nameEl);

    if (isMatch) {
      const badge = document.createElement("span");
      badge.className = "match-badge";
      badge.textContent = "Matches tab";
      nameRow.appendChild(badge);
    }

    const patternEl = document.createElement("div");
    patternEl.className = "script-pattern mono";
    patternEl.textContent = entry.pattern;
    patternEl.title = entry.pattern;

    const dateEl = document.createElement("div");
    dateEl.className = "script-date";
    dateEl.textContent = formatDate(entry.createdAt);

    meta.append(nameRow, patternEl, dateEl);

    const actions = document.createElement("div");
    actions.className = "script-actions";

    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "btn btn-ghost btn-sm";
    viewBtn.textContent = isExpanded ? "Hide" : "View";
    viewBtn.addEventListener("click", () => {
      if (expandedIds.has(entry.id)) {
        expandedIds.delete(entry.id);
      } else {
        expandedIds.add(entry.id);
      }
      renderScripts();
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "btn btn-danger-ghost btn-sm";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", async () => {
      deleteBtn.disabled = true;
      try {
        await sendBgMessage({ type: "DELETE_SCRIPT", id: entry.id });
        expandedIds.delete(entry.id);
        setStatus("Deleted script.", "success");
        await renderScripts();
      } catch (err) {
        setStatus(err.message, "error");
        deleteBtn.disabled = false;
      }
    });

    actions.append(viewBtn, deleteBtn);
    top.append(meta, actions);
    li.appendChild(top);

    if (isExpanded) {
      const details = document.createElement("div");
      details.className = "script-details";

      const fullPattern = document.createElement("div");
      fullPattern.className = "details-pattern mono";
      fullPattern.textContent = `Match: ${entry.pattern}`;

      const pre = document.createElement("pre");
      pre.className = "code-preview mono";
      pre.textContent = entry.code;

      const detailsActions = document.createElement("div");
      detailsActions.className = "details-actions";

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "btn btn-ghost btn-sm";
      loadBtn.textContent = "Load to Editor";
      loadBtn.addEventListener("click", () => {
        patternInput.value = entry.pattern;
        nameInput.value = entry.name || "";
        codeInput.value = entry.code;
        codeInput.focus();
        setStatus("Loaded script into editor.", "success");
      });

      const runNowBtn = document.createElement("button");
      runNowBtn.type = "button";
      runNowBtn.className = "btn btn-primary btn-sm";
      runNowBtn.textContent = "Run on Tab";
      runNowBtn.disabled = !canInjectActiveTab || !userScriptsReady;
      runNowBtn.addEventListener("click", async () => {
        runNowBtn.disabled = true;
        try {
          const res = await sendBgMessage({
            type: "RUN_SCRIPT",
            tabId: activeTab.id,
            code: entry.code,
          });
          if (res.warning) {
            setStatus(res.warning, "warning");
          } else {
            setStatus("Executed script on active tab.", "success");
          }
        } catch (err) {
          setStatus(err.message, "error");
        } finally {
          runNowBtn.disabled = !canInjectActiveTab || !userScriptsReady;
        }
      });

      detailsActions.append(loadBtn, runNowBtn);
      details.append(fullPattern, pre, detailsActions);
      li.appendChild(details);
    }

    scriptsListEl.appendChild(li);
  }
}

async function handleApply(reload) {
  setStatus("");
  applyBtn.disabled = true;
  applyReloadBtn.disabled = true;

  try {
    const res = await sendBgMessage({
      type: "APPLY_SCRIPT",
      payload: {
        pattern: patternInput.value,
        name: nameInput.value,
        code: codeInput.value,
        tabId: activeTab?.id,
        reload,
      },
    });

    if (res.warning) {
      setStatus(res.warning, "warning");
    } else if (reload) {
      setStatus("Saved & reloading active tab…", "success");
    } else {
      setStatus("Applied to active tab & saved.", "success");
    }

    await renderScripts();
  } catch (err) {
    if (err.code === "USER_SCRIPTS_DISABLED") {
      await refreshPermissionBanner();
    }
    setStatus(err.message, "error");
  } finally {
    updateActionState();
  }
}

scopeExactBtn.addEventListener("click", () => updateScopeButtons("exact"));
scopeSiteBtn.addEventListener("click", () => updateScopeButtons("site"));
applyBtn.addEventListener("click", () => handleApply(false));
applyReloadBtn.addEventListener("click", () => handleApply(true));

codeInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    if (!applyBtn.disabled) {
      handleApply(e.shiftKey);
    }
  }
});

openSettingsBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
});

recheckBtn.addEventListener("click", () => refreshPermissionBanner({ syncOnReady: true }));

async function init() {
  const userScriptsCheck = isUserScriptsAvailable();
  const [[tab], scripts] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    getSavedScripts(),
  ]);

  activeTab = tab || null;
  canInjectActiveTab = isInjectableUrl(activeTab?.url);

  if (canInjectActiveTab) {
    activeHostEl.textContent = activeTab.url;
    activeHostEl.title = activeTab.url;
    restrictedBanner.classList.add("hidden");
    updateScopeButtons(currentScope);
  } else {
    activeHostEl.textContent = activeTab?.url || "No active web tab";
    restrictedBanner.classList.remove("hidden");
  }

  updateActionState();
  await renderScripts(scripts);
  await refreshPermissionBanner({ checkPromise: userScriptsCheck });
}

init().catch((err) => {
  setStatus(err.message, "error");
});
