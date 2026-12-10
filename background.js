import {
  applyScript,
  deleteScript,
  executeOnTab,
  syncUserScripts,
} from "./shared/script-manager.js";
import { handlePageCheck, registerRedirectListeners } from "./redirects/controller.js";

registerRedirectListeners();

chrome.runtime.onInstalled.addListener(() => {
  syncUserScripts().catch((err) => {
    console.warn("syncUserScripts onInstalled skipped:", err);
  });
});

chrome.runtime.onStartup.addListener(() => {
  syncUserScripts().catch((err) => {
    console.warn("syncUserScripts onStartup skipped:", err);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((data) => sendResponse({ ok: true, ...data }))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err?.message || "Unexpected error",
        code: err?.code || null,
      })
    );
  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "APPLY_SCRIPT":
      return await applyScript(message.payload);
    case "DELETE_SCRIPT": {
      const scripts = await deleteScript(message.id);
      return { scripts };
    }
    case "RUN_SCRIPT":
      return await executeOnTab(message.tabId, message.code);
    case "SYNC_SCRIPTS":
      return await syncUserScripts();
    case "CHECK_PAGE_REDIRECT":
      return await handlePageCheck(sender, message);
    default:
      throw new Error(`Unknown message type: ${message?.type}`);
  }
}
