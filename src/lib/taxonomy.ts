import { isPortableArticleRouteSegment, normalizeArticleRouteSegment } from './article-paths';
import type { Category } from './types';

export type TagAliases = Record<string, string>;

// Match Rust's UTF-8 lexical order, including non-BMP characters.
export function compareLabels(left: string, right: string) {
  let i = 0;
  while (i < left.length && i < right.length) {
    const a = left.codePointAt(i)!, b = right.codePointAt(i)!;
    if (a !== b) return a - b;
    i += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
}

export function tagSegment(name: string, aliases?: TagAliases) {
  return aliases && Object.hasOwn(aliases, name) ? aliases[name] : name;
}

export function tagPath(name: string, aliases?: TagAliases) {
  return '/tags/' + encodeURIComponent(tagSegment(name, aliases));
}

export function tagLabel(segment: string, aliases?: TagAliases) {
  if (!segment.startsWith('~t-') || !aliases) return segment;
  return Object.keys(aliases).find(label => aliases[label] === segment) ?? segment;
}

// Public fallback only. Never infer a real category name or rewrite source IDs.
export function readerCategories(configured: Category[], ids: Iterable<string | undefined>) {
  const result = [...configured];
  const taken = new Set(configured.map(c => normalizeArticleRouteSegment(c.id)));
  for (const id of [...new Set(ids)].sort((a,b) => compareLabels(a ?? '', b ?? ''))) {
    if (!id || !isPortableArticleRouteSegment(id) || new TextEncoder().encode(id).length > 160) continue;
    const key = normalizeArticleRouteSegment(id);
    if (taken.has(key)) continue;
    taken.add(key);
    result.push({ id, name: '未分类（' + id + '）', color: '#64748b' });
  }
  return result;
}
