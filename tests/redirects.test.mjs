import test from "node:test";
import assert from "node:assert/strict";

import {
  evaluatePageRules,
  evaluateUrlRules,
  isRuleUrlExcluded,
  matchesHostPattern,
  matchesUrlPattern,
  resolveTargetUrl,
} from "../redirects/engine.js";
import { isMediumOriginPage, isMediumResponseHeaders, REDIRECT_RULES } from "../redirects/rules.js";

test("matchesHostPattern handles exact, wildcard subdomain, and *", () => {
  assert.equal(matchesHostPattern("medium.com", "medium.com"), true);
  assert.equal(matchesHostPattern("MEDIUM.COM", "medium.com"), true);
  assert.equal(matchesHostPattern("sub.medium.com", "medium.com"), false);
  assert.equal(matchesHostPattern("sub.medium.com", "*.medium.com"), true);
  assert.equal(matchesHostPattern("a.b.medium.com", "*.medium.com"), true);
  assert.equal(matchesHostPattern("medium.com", "*.medium.com"), false);
  assert.equal(matchesHostPattern("notmedium.com", "*.medium.com"), false);
  assert.equal(matchesHostPattern("anything.dev", "*"), true);
});

test("matchesUrlPattern supports globs and RegExp", () => {
  const url = new URL("https://example.com/posts/hello-world?ref=1");
  assert.equal(matchesUrlPattern("https://example.com/posts/*", url), true);
  assert.equal(matchesUrlPattern("https://example.com/other/*", url), false);
  assert.equal(matchesUrlPattern(/\/posts\/hello-world/, url), true);
});

test("evaluateUrlRules redirects medium.com and subdomains to Freedium", () => {
  const direct = evaluateUrlRules(
    REDIRECT_RULES,
    "https://medium.com/@author/my-article-123?source=rss"
  );
  assert.equal(
    direct?.targetUrl,
    "https://freedium-mirror.cfd/https://medium.com/@author/my-article-123?source=rss"
  );
  assert.equal(direct?.via, "url");

  const sub = evaluateUrlRules(
    REDIRECT_RULES,
    "https://towardsdatascience.medium.com/deep-dive-456"
  );
  assert.equal(
    sub?.targetUrl,
    "https://freedium-mirror.cfd/https://towardsdatascience.medium.com/deep-dive-456"
  );
});

test("evaluateUrlRules excludes Freedium itself, shortlinks, asset subdomains, and /r/ wrappers", () => {
  const blocked = [
    "https://freedium-mirror.cfd/https://medium.com/@author/my-article-123",
    "https://sub.freedium-mirror.cfd/something",
    "https://link.medium.com/abc123",
    "https://r.medium.com/abc123",
    "https://miro.medium.com/v2/resize:fit:1200/1*abc.png",
    "https://cdn-client.medium.com/lite/static/js/main.js",
    "https://medium.com/r/?url=https%3A%2F%2Fgithub.com",
    "chrome://extensions/",
    "file:///tmp/test.html",
  ];

  for (const url of blocked) {
    assert.equal(evaluateUrlRules(REDIRECT_RULES, url), null, `Expected null for ${url}`);
  }
});

test("evaluateUrlRules matches cached custom domains and response headers", () => {
  const customUrl = "https://towardsdatascience.com/some-ml-article-999";
  assert.equal(evaluateUrlRules(REDIRECT_RULES, customUrl), null);

  const viaCache = evaluateUrlRules(REDIRECT_RULES, customUrl, {
    cachedRuleId: "medium-to-freedium",
  });
  assert.equal(
    viaCache?.targetUrl,
    "https://freedium-mirror.cfd/https://towardsdatascience.com/some-ml-article-999"
  );
  assert.equal(viaCache?.via, "cache");

  const viaHeader = evaluateUrlRules(REDIRECT_RULES, customUrl, {
    headers: [{ name: "X-Powered-By", value: "Medium" }],
  });
  assert.equal(
    viaHeader?.targetUrl,
    "https://freedium-mirror.cfd/https://towardsdatascience.com/some-ml-article-999"
  );
  assert.equal(viaHeader?.via, "headers");
});

test("isMediumResponseHeaders detects Medium headers without false positives", () => {
  assert.equal(isMediumResponseHeaders([{ name: "x-powered-by", value: "Medium" }]), true);
  assert.equal(isMediumResponseHeaders([{ name: "x-medium-fulfilled-by", value: "foo" }]), true);
  assert.equal(
    isMediumResponseHeaders([
      { name: "content-security-policy", value: "script-src https://cdn-client.medium.com" },
    ]),
    true
  );
  assert.equal(isMediumResponseHeaders([{ name: "server", value: "cloudflare" }]), false);
});

test("evaluatePageRules detects Medium custom domains via page metadata and prevents loops on Freedium", () => {
  const mediumCustomDomainSignals = {
    metas: [
      { property: "og:site_name", content: "Better Programming" },
      { property: "al:ios:app_name", content: "Medium" },
      { property: "al:ios:url", content: "medium://p/abcdef123456" },
    ],
    links: [],
    scripts: [],
  };

  const match = evaluatePageRules(
    REDIRECT_RULES,
    "https://betterprogramming.pub/clean-architecture-abcdef123456",
    mediumCustomDomainSignals
  );
  assert.equal(
    match?.targetUrl,
    "https://freedium-mirror.cfd/https://betterprogramming.pub/clean-architecture-abcdef123456"
  );

  // Even if Freedium mirrors Medium's <meta> tags, Freedium itself must NEVER redirect.
  const onFreedium = evaluatePageRules(
    REDIRECT_RULES,
    "https://freedium-mirror.cfd/https://betterprogramming.pub/clean-architecture-abcdef123456",
    mediumCustomDomainSignals
  );
  assert.equal(onFreedium, null);
});

test("isMediumOriginPage handles osd.xml, bundle+asset corroboration, and rejects unrelated pages", () => {
  assert.equal(
    isMediumOriginPage({
      metas: [],
      links: [
        {
          rel: "search",
          type: "application/opensearchdescription+xml",
          title: "Medium",
          href: "/osd.xml",
        },
      ],
      scripts: [],
    }),
    true
  );

  assert.equal(
    isMediumOriginPage({
      metas: [],
      links: [{ rel: "preconnect", href: "https://glyph.medium.com" }],
      scripts: ["https://cdn-client.medium.com/lite/static/js/123.js"],
    }),
    true
  );

  assert.equal(
    isMediumOriginPage({
      metas: [
        { property: "og:site_name", content: "My Personal Blog" },
        { name: "description", content: "A blog post mentioning Medium" },
      ],
      links: [{ rel: "canonical", href: "https://example.com/post" }],
      scripts: ["https://example.com/app.js"],
    }),
    false
  );
});

test("custom JS rule with standalone shouldRedirectUrl and buildTarget works", () => {
  const customRules = [
    {
      id: "twitter-to-xcancel",
      enabled: true,
      shouldRedirectUrl(url) {
        return url.hostname === "x.com" && url.pathname.includes("/status/");
      },
      buildTarget(url) {
        return `https://xcancel.com${url.pathname}${url.search}`;
      },
    },
    {
      id: "disabled-rule",
      enabled: false,
      hosts: ["example.com"],
      targetPrefix: "https://mirror.example/",
    },
  ];

  const tweet = evaluateUrlRules(customRules, "https://x.com/user/status/12345?s=20");
  assert.equal(tweet?.targetUrl, "https://xcancel.com/user/status/12345?s=20");
  assert.equal(tweet?.via, "custom");

  assert.equal(evaluateUrlRules(customRules, "https://x.com/home"), null);
  assert.equal(evaluateUrlRules(customRules, "https://example.com/test"), null);
});

test("isRuleUrlExcluded and resolveTargetUrl guard against self-redirect loops", () => {
  const rule = {
    id: "self-loop",
    targetPrefix: "https://mirror.test/",
    buildTarget: (url) => url.href,
  };
  const url = new URL("https://source.test/page");
  assert.equal(isRuleUrlExcluded(url, rule), false);
  assert.equal(resolveTargetUrl(rule, url), null);
});

test("controller caches discovered custom domains, updates tabs, and guards against loops", async () => {
  const storageData = {};
  const tabUpdates = [];
  const listeners = {
    onBeforeNavigate: [],
    onCommitted: [],
    onHistoryStateUpdated: [],
    onBeforeRedirect: [],
    onHeadersReceived: [],
    onRemoved: [],
  };

  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: storageData[key] };
        },
        async set(obj) {
          Object.assign(storageData, obj);
        },
      },
    },
    tabs: {
      async update(tabId, props) {
        tabUpdates.push({ tabId, ...props });
      },
      onRemoved: {
        addListener(fn) {
          listeners.onRemoved.push(fn);
        },
      },
    },
    webNavigation: {
      onBeforeNavigate: {
        addListener(fn) {
          listeners.onBeforeNavigate.push(fn);
        },
      },
      onCommitted: {
        addListener(fn) {
          listeners.onCommitted.push(fn);
        },
      },
      onHistoryStateUpdated: {
        addListener(fn) {
          listeners.onHistoryStateUpdated.push(fn);
        },
      },
    },
    webRequest: {
      onBeforeRedirect: {
        addListener(fn) {
          listeners.onBeforeRedirect.push(fn);
        },
      },
      onHeadersReceived: {
        addListener(fn) {
          listeners.onHeadersReceived.push(fn);
        },
      },
    },
  };

  const {
    handleNavigationUrl,
    handlePageCheck,
    registerRedirectListeners,
    shouldAllowTabRedirect,
  } = await import("../redirects/controller.js");

  registerRedirectListeners();

  // Direct medium.com navigation updates tab immediately.
  const didDirectRedirect = await handleNavigationUrl(10, "https://medium.com/@dev/post-1");
  assert.equal(didDirectRedirect, true);
  assert.equal(tabUpdates.length, 1);
  assert.equal(tabUpdates[0].url, "https://freedium-mirror.cfd/https://medium.com/@dev/post-1");

  // Duplicate event for same navigation within 1.5s is suppressed.
  const didDuplicate = await handleNavigationUrl(10, "https://medium.com/@dev/post-1");
  assert.equal(didDuplicate, false);
  assert.equal(tabUpdates.length, 1);

  // Page detector discovers custom domain, returns redirectUrl, and caches host.
  const pageResult = await handlePageCheck(
    { tab: { id: 11 } },
    {
      url: "https://uxdesign.cc/some-ux-article-888",
      signals: {
        metas: [{ property: "al:ios:app_name", content: "Medium" }],
        links: [],
        scripts: [],
      },
    }
  );
  assert.equal(
    pageResult.redirectUrl,
    "https://freedium-mirror.cfd/https://uxdesign.cc/some-ux-article-888"
  );
  assert.ok(storageData.redirectCachedHosts["uxdesign.cc"]);

  // Next visit to cached custom domain redirects via handleNavigationUrl without page load!
  const didCachedRedirect = await handleNavigationUrl(12, "https://uxdesign.cc/another-post-999");
  assert.equal(didCachedRedirect, true);
  assert.equal(tabUpdates.at(-1)?.tabId, 12);
  assert.equal(
    tabUpdates.at(-1)?.url,
    "https://freedium-mirror.cfd/https://uxdesign.cc/another-post-999"
  );

  // Shortlink 302 redirect target triggers via onBeforeRedirect listener.
  await listeners.onBeforeRedirect[0]({
    tabId: 13,
    redirectUrl: "https://medium.com/p/shortlink-resolved",
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    tabUpdates.find((u) => u.tabId === 13)?.url,
    "https://freedium-mirror.cfd/https://medium.com/p/shortlink-resolved"
  );

  // Prerender navigation is ignored.
  await listeners.onBeforeNavigate[0]({
    tabId: 14,
    frameId: 0,
    frameType: "prerender",
    url: "https://medium.com/p/prerendered",
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(tabUpdates.find((u) => u.tabId === 14), undefined);

  // Loop circuit breaker stops after 5 redirects in 3s.
  const baseNow = 100000;
  for (let i = 0; i < 5; i++) {
    assert.equal(
      shouldAllowTabRedirect(99, `https://a.test/${i}`, `https://b.test/${i}`, baseNow + i * 100),
      true
    );
  }
  assert.equal(
    shouldAllowTabRedirect(99, "https://a.test/5", "https://b.test/5", baseNow + 600),
    false
  );
});
