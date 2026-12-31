const articleRouteSegmentPattern = /^[\p{Alphabetic}\p{N}](?:[\p{Alphabetic}\p{N}._~-]*[\p{Alphabetic}\p{N}_~-])?$/u;
const windowsDeviceNamePattern = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function isPortableArticleRouteSegment(value: string): boolean {
  const normalizedValue = value.normalize('NFC');

  return (
    articleRouteSegmentPattern.test(normalizedValue) &&
    !windowsDeviceNamePattern.test(normalizedValue)
  );
}

export function normalizeArticleRouteSegment(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

export function encodeArticleRouteSegment(value: string): string {
  return encodeURIComponent(value);
}

// Next's export worker may supply percent-encoded dynamic params. Local
// content and CMS snapshots always use the original Unicode spelling.
export function staticRouteValue(value:string) {
  try {return decodeURIComponent(value);}
  catch {return value;}
}

export function buildArticlePath(prefix: 'post' | 'posts', idOrSlug: string): string {
  return `/${prefix}/${encodeArticleRouteSegment(idOrSlug)}`;
}

export function buildCanonicalArticlePath(slug: string): string {
  return buildArticlePath('posts', slug);
}
