// @ts-check
// Shared with the dependency-free deployment check, including inside an exported site.

export const cloudScript = 'https://cloud.umami.is/script.js';
export const websiteIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hostname =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

// Tracking scripts execute in the reader's origin. Accept an explicit public
// HTTPS URL, or a root-relative path to an operator-controlled proxy.
// Loopback HTTP is useful for development without relaxing production checks.
/** @param {string} value
 * @param {boolean} script */
export function umamiUrl(value, script) {
  if (
    !value ||
    value.length > 2048 ||
    /[\\?#\s<>"'\u0085]/u.test(value) ||
    [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    return;
  // Reverse proxies may decode path separators before normalizing dot
  // segments. Only inspect the decoded shape; keep the actual URL intact.
  const pathShape = value.replace(/%2f|%5c/gi, '/').replace(/%2e/gi, '.');
  if (pathShape.startsWith('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(pathShape)) return;
  const local = value.startsWith('/');
  if (!local && !/^https?:\/\/[^/@]+(?:\/|$)/i.test(value)) return;
  try {
    const url = new URL(value, 'https://site.invalid');
    if (
      url.username ||
      url.password ||
      (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
      (script && url.pathname.endsWith('/'))
    )
      return;
    const path = script ? url.pathname : url.pathname.replace(/\/+$/, '') || '/';
    return (local ? '' : url.origin) + path;
  } catch {
    return;
  }
}

/** @param {string} value */
export function umamiDomains(value) {
  if (!value || value.length > 1024) return;
  const names = value.split(',').map((name) => name.trim());
  if (names.some((name) => name.length > 253 || (!hostname.test(name) && name !== '[::1]'))) return;
  return [...new Set(names.map((name) => name.toLowerCase()))].join(',');
}

/** @param {string} value */
export function validUmamiTag(value) {
  return value.length <= 50 && /^[a-zA-Z0-9_.-]+$/.test(value);
}

/** @param {import('./reader-service-settings').ReaderServices} [config] */
export function umamiOptions(config) {
  // A cached or external CMS response may predate the current schema. Never
  // fall back to Cloud when a non-string custom address was supplied.
  if (
    typeof config?.umamiWebsiteId !== 'string' ||
    !websiteIdPattern.test(config.umamiWebsiteId) ||
    (config.umamiEnabled !== undefined && config.umamiEnabled !== true) ||
    (config.umamiEvents !== undefined && typeof config.umamiEvents !== 'boolean') ||
    [config.umamiScriptUrl, config.umamiHostUrl, config.umamiDomains, config.umamiTag].some(
      (value) => value !== undefined && typeof value !== 'string',
    )
  )
    return;
  const script = umamiUrl(config.umamiScriptUrl || cloudScript, true);
  const host = config.umamiHostUrl ? umamiUrl(config.umamiHostUrl, false) : undefined;
  const domains = config.umamiDomains ? umamiDomains(config.umamiDomains) : undefined;
  const tag = config.umamiTag || undefined;
  if (
    !script ||
    (config.umamiHostUrl && !host) ||
    (config.umamiDomains && !domains) ||
    (tag && !validUmamiTag(tag))
  )
    return;
  return {
    website: config.umamiWebsiteId.toLowerCase(),
    script,
    host,
    domains,
    tag,
    events: config.umamiEvents === true,
  };
}

/** @param {NonNullable<ReturnType<typeof umamiOptions>>} options
 * @param {string} host */
export function matchesDomain(options, host) {
  return !options.domains || options.domains.split(',').includes(host.toLowerCase());
}
