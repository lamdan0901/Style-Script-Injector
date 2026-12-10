(function () {
  if (window.top !== window) return;
  if (location.protocol !== "http:" && location.protocol !== "https:") return;

  let redirected = false;
  let lastSignalSignature = "";
  let observer = null;

  function collectSignals() {
    const root = document.head || document;
    const metas = [];
    for (const el of root.querySelectorAll("meta")) {
      const name = el.getAttribute("name") || "";
      const property = el.getAttribute("property") || "";
      const content = el.getAttribute("content") || "";
      if ((name || property) && content) {
        metas.push({ name, property, content });
      }
    }

    const links = [];
    for (const el of root.querySelectorAll("link")) {
      const rel = el.getAttribute("rel") || "";
      const type = el.getAttribute("type") || "";
      const title = el.getAttribute("title") || "";
      const href = el.getAttribute("href") || "";
      if (rel || href) {
        links.push({ rel, type, title, href });
      }
    }

    const scripts = [];
    for (const el of root.querySelectorAll("script[src]")) {
      const src = el.getAttribute("src") || "";
      if (src) {
        scripts.push(src);
      }
    }

    const canonicalEl = root.querySelector('link[rel="canonical"]');
    return {
      metas,
      links,
      scripts,
      canonicalUrl: canonicalEl ? canonicalEl.href : null,
      title: document.title || "",
    };
  }

  function checkPageRedirect() {
    if (redirected || document.prerendering) return;
    if (!chrome?.runtime?.id) return;

    const signals = collectSignals();
    const signature = `${signals.metas.length}:${signals.links.length}:${signals.scripts.length}:${location.href}`;
    if (signature === lastSignalSignature) return;
    lastSignalSignature = signature;

    try {
      chrome.runtime.sendMessage(
        {
          type: "CHECK_PAGE_REDIRECT",
          url: location.href,
          signals,
        },
        (response) => {
          if (chrome.runtime.lastError || redirected) return;
          if (response?.ok && response.redirectUrl && response.redirectUrl !== location.href) {
            redirected = true;
            if (observer) {
              observer.disconnect();
              observer = null;
            }
            window.stop();
            window.location.replace(response.redirectUrl);
          }
        }
      );
    } catch {
      // Ignore invalidated extension context after reload.
    }
  }

  // Check as soon as <body> appears (meaning <head> has finished streaming in) to minimize flicker.
  if (document.body) {
    checkPageRedirect();
  } else if (document.documentElement) {
    observer = new MutationObserver(() => {
      if (document.body) {
        observer.disconnect();
        observer = null;
        checkPageRedirect();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: false });
  }

  if (document.prerendering) {
    document.addEventListener("prerenderingchange", checkPageRedirect, { once: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        checkPageRedirect();
      },
      { once: true }
    );
  } else {
    checkPageRedirect();
  }
})();
