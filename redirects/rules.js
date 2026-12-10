/**
 * Check whether HTTP response headers indicate the page is served by Medium.
 */
export function isMediumResponseHeaders(headers) {
  if (!Array.isArray(headers)) return false;

  for (const header of headers) {
    const name = (header?.name || "").toLowerCase();
    const value = (header?.value || "").toLowerCase();

    if (name === "x-powered-by" && value.includes("medium")) {
      return true;
    }
    if (name.startsWith("x-medium-")) {
      return true;
    }
    if (name === "content-security-policy" && value.includes("cdn-client.medium.com")) {
      return true;
    }
  }

  return false;
}

/**
 * Check whether extracted <head> page metadata identifies a Medium-hosted page
 * (covers both medium.com and Medium custom domains like towardsdatascience.com).
 */
export function isMediumOriginPage(signals) {
  if (!signals || typeof signals !== "object") return false;

  const metas = Array.isArray(signals.metas) ? signals.metas : [];
  const links = Array.isArray(signals.links) ? signals.links : [];
  const scripts = Array.isArray(signals.scripts) ? signals.scripts : [];

  const appNameKeys = new Set(["al:ios:app_name", "al:android:app_name", "twitter:app:name:iphone"]);
  const appUrlKeys = new Set(["al:ios:url", "al:android:url", "twitter:app:url:iphone"]);

  let hasMediumMetaHint = false;

  for (const meta of metas) {
    const key = (meta?.property || meta?.name || "").trim().toLowerCase();
    const content = (meta?.content || "").trim().toLowerCase();
    if (!key || !content) continue;

    if (appNameKeys.has(key) && content === "medium") {
      return true;
    }
    if (appUrlKeys.has(key) && content.startsWith("medium://")) {
      return true;
    }
    if (
      (key === "og:site_name" || key === "twitter:site") &&
      (content === "medium" || content === "@medium")
    ) {
      hasMediumMetaHint = true;
    }
  }

  let hasMediumAssetHint = false;

  for (const link of links) {
    const rel = (link?.rel || "").toLowerCase();
    const type = (link?.type || "").toLowerCase();
    const title = (link?.title || "").trim().toLowerCase();
    const href = (link?.href || "").toLowerCase();

    if (
      rel.split(/\s+/).includes("search") &&
      type === "application/opensearchdescription+xml" &&
      title === "medium"
    ) {
      return true;
    }

    if (href.includes("cdn-client.medium.com") || href.includes("glyph.medium.com")) {
      hasMediumAssetHint = true;
    }
  }

  const hasMediumClientScript = scripts.some((src) =>
    String(src || "")
      .toLowerCase()
      .includes("cdn-client.medium.com")
  );

  // Require both Medium's client bundle and corroborating asset/meta evidence to avoid false positives.
  return hasMediumClientScript && (hasMediumAssetHint || hasMediumMetaHint);
}

/**
 * Custom redirect rules evaluated automatically across all browser tabs/navigations.
 *
 * Each rule supports declarative fields plus optional custom JS functions:
 * - id: string
 * - name: string
 * - enabled?: boolean (default true)
 * - hosts?: string[] (exact hostnames or "*.domain.com")
 * - matchPattern?: string | RegExp | Array<string | RegExp>
 * - excludeHosts?: string[]
 * - excludePatterns?: string | RegExp | Array<string | RegExp>
 * - shouldRedirectUrl?: (url: URL, context) => boolean
 * - matchHeaders?: (headers: Array<{name, value}>, url: URL) => boolean
 * - matchPage?: (signals, url: URL) => boolean
 * - targetPrefix?: string
 * - buildTarget?: (url: URL, context) => string | null
 * - cacheMatchedHost?: boolean (cache discovered custom domains for pre-request redirects)
 */
export const REDIRECT_RULES = [
  {
    id: "medium-to-freedium",
    name: "Medium -> Freedium Mirror",
    enabled: true,
    hosts: ["medium.com", "*.medium.com"],
    excludeHosts: [
      "freedium-mirror.cfd",
      "*.freedium-mirror.cfd",
      // Let Medium shortlinks resolve to their destination before evaluating redirect rules.
      "link.medium.com",
      "r.medium.com",
      // Exclude Medium CDN/API/asset subdomains.
      "miro.medium.com",
      "cdn-client.medium.com",
      "cdn-images-1.medium.com",
      "cdn-static-1.medium.com",
      "glyph.medium.com",
      "api.medium.com",
    ],
    shouldRedirectUrl(url) {
      // Skip Medium's outbound link wrapper so external links resolve to their real destination.
      if (url.pathname.startsWith("/r/")) {
        return false;
      }
      return true;
    },
    matchHeaders: isMediumResponseHeaders,
    matchPage: isMediumOriginPage,
    cacheMatchedHost: true,
    targetPrefix: "https://freedium-mirror.cfd/",
    buildTarget(url) {
      return `https://freedium-mirror.cfd/${url.href}`;
    },
  },
];
