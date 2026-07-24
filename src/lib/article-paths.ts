const articleRouteSegmentPattern = /^[\p{L}\p{N}](?:[\p{L}\p{N}._~-]*[\p{L}\p{N}_~-])?$/u;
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

export function buildArticlePath(prefix: 'post' | 'posts', idOrSlug: string): string {
  return `/${prefix}/${encodeArticleRouteSegment(idOrSlug)}`;
}

export function buildCanonicalArticlePath(slug: string): string {
  return buildArticlePath('posts', slug);
}
