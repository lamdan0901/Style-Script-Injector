function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(glob) {
  return new RegExp(`^${escapeRegex(glob).replace(/\\\*/g, ".*")}$`);
}

/**
 * Check if a hostname matches an exact host or wildcard pattern (e.g. "*.medium.com").
 */
export function matchesHostPattern(hostname, pattern) {
  if (!hostname || !pattern) return false;
  const host = hostname.toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!pat) return false;
  if (pat === "*") return true;
  if (pat.startsWith("*.")) {
    const base = pat.slice(2);
    return Boolean(base) && host.endsWith(`.${base}`);
  }
  return host === pat;
}

/**
 * Check if a URL matches a RegExp or glob string pattern.
 */
export function matchesUrlPattern(pattern, url) {
  if (!pattern || !url) return false;
  if (pattern instanceof RegExp) {
    return pattern.test(url.href);
  }
  if (typeof pattern === "string") {
    return globToRegex(pattern).test(url.href);
  }
  return false;
}

function parseHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function getTargetHostname(rule) {
  if (!rule?.targetPrefix || typeof rule.targetPrefix !== "string") return null;
  try {
    return new URL(rule.targetPrefix).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Return true if the URL is excluded by rule exclusions or matches the redirect target itself.
 */
export function isRuleUrlExcluded(url, rule) {
  if (!url || !rule) return true;

  const targetHost = getTargetHostname(rule);
  if (targetHost && matchesHostPattern(url.hostname, targetHost)) {
    return true;
  }

  if (rule.targetPrefix && url.href.startsWith(rule.targetPrefix)) {
    return true;
  }

  if (
    Array.isArray(rule.excludeHosts) &&
    rule.excludeHosts.some((pattern) => matchesHostPattern(url.hostname, pattern))
  ) {
    return true;
  }

  if (rule.excludePatterns) {
    const patterns = Array.isArray(rule.excludePatterns)
      ? rule.excludePatterns
      : [rule.excludePatterns];
    if (patterns.some((pattern) => matchesUrlPattern(pattern, url))) {
      return true;
    }
  }

  return false;
}

/**
 * Compute and validate the redirect destination URL for a matched rule.
 */
export function resolveTargetUrl(rule, url, context = {}) {
  let target = null;
  if (typeof rule.buildTarget === "function") {
    target = rule.buildTarget(url, context);
  } else if (typeof rule.targetPrefix === "string" && rule.targetPrefix) {
    target = `${rule.targetPrefix}${url.href}`;
  }

  if (!target || typeof target !== "string") return null;

  const parsedTarget = parseHttpUrl(target);
  if (!parsedTarget) return null;

  // Guard against direct self-redirects.
  if (parsedTarget.href === url.href) return null;

  return parsedTarget.href;
}

function checkCustomCondition(rule, url, context) {
  if (typeof rule.shouldRedirectUrl !== "function") return true;
  try {
    return Boolean(rule.shouldRedirectUrl(url, context));
  } catch (err) {
    console.warn(`Rule "${rule.id}" shouldRedirectUrl threw:`, err);
    return false;
  }
}

/**
 * Evaluate URL-, cache-, and header-stage redirect rules against a navigation URL.
 * Returns { rule, targetUrl, via } or null.
 */
export function evaluateUrlRules(rules, rawUrl, options = {}) {
  const url = parseHttpUrl(rawUrl);
  if (!url || !Array.isArray(rules)) return null;

  const { cachedRuleId = null, headers = null } = options;

  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    if (isRuleUrlExcluded(url, rule)) continue;

    const hasHosts = Array.isArray(rule.hosts) && rule.hosts.length > 0;
    const hasPattern = Boolean(rule.matchPattern);

    const hostMatched = hasHosts && rule.hosts.some((h) => matchesHostPattern(url.hostname, h));

    const patterns = rule.matchPattern
      ? Array.isArray(rule.matchPattern)
        ? rule.matchPattern
        : [rule.matchPattern]
      : [];
    const patternMatched = patterns.some((p) => matchesUrlPattern(p, url));

    const cachedMatched = Boolean(cachedRuleId && cachedRuleId === rule.id);

    let headerMatched = false;
    if (headers && typeof rule.matchHeaders === "function") {
      try {
        headerMatched = Boolean(rule.matchHeaders(headers, url));
      } catch (err) {
        console.warn(`Rule "${rule.id}" matchHeaders threw:`, err);
      }
    }

    let via = null;
    if (hostMatched || patternMatched) {
      via = "url";
    } else if (cachedMatched) {
      via = "cache";
    } else if (headerMatched) {
      via = "headers";
    } else if (
      !hasHosts &&
      !hasPattern &&
      typeof rule.matchPage !== "function" &&
      typeof rule.matchHeaders !== "function" &&
      typeof rule.shouldRedirectUrl === "function"
    ) {
      // Rules with only a custom JS predicate run across all HTTP(S) URLs.
      via = "custom";
    }

    if (!via) continue;

    const context = { via, headers };
    if (!checkCustomCondition(rule, url, context)) continue;

    const targetUrl = resolveTargetUrl(rule, url, context);
    if (targetUrl) {
      return { rule, targetUrl, via };
    }
  }

  return null;
}

/**
 * Evaluate page-metadata rules (e.g. custom domains detected via <head> tags).
 * Returns { rule, targetUrl, via: "page" } or null.
 */
export function evaluatePageRules(rules, rawUrl, signals) {
  const url = parseHttpUrl(rawUrl);
  if (!url || !Array.isArray(rules) || !signals) return null;

  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    if (typeof rule.matchPage !== "function") continue;
    if (isRuleUrlExcluded(url, rule)) continue;

    const context = { via: "page", signals };
    if (!checkCustomCondition(rule, url, context)) continue;

    let matched = false;
    try {
      matched = Boolean(rule.matchPage(signals, url));
    } catch (err) {
      console.warn(`Rule "${rule.id}" matchPage threw:`, err);
    }
    if (!matched) continue;

    const targetUrl = resolveTargetUrl(rule, url, context);
    if (targetUrl) {
      return { rule, targetUrl, via: "page" };
    }
  }

  return null;
}
