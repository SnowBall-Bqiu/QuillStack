/** Footer destinations can also be local links, anchors and contact links. */
export function isFooterHref(value: string): boolean {
  const href = value.trim();
  if (!href || /[\\\p{Cc}]/u.test(value) || href.startsWith('//')) return false;
  const colon = href.indexOf(':');
  if (colon < 0 || /[/?#]/.test(href.slice(0, colon))) return true;
  if (/^(mailto|tel):/i.test(href)) return !!href.slice(href.indexOf(':') + 1).trim();
  if (!/^https?:\/\/[^/]/i.test(href)) return false;
  try {
    return !!new URL(href).hostname;
  } catch {
    return false;
  }
}

export function isFooterImage(value: string): boolean {
  return /^(?:\/(?!\/)|https?:\/\/)/i.test(value.trim()) && isFooterHref(value);
}
