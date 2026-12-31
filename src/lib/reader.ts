import { compareLabels } from './taxonomy';
// Shared between the statically generated blog and the browser-only CMS.
export interface ReaderArticle {
  id?: string;
  slug: string;
  title: string;
  publishedAt: string;
  excerpt?: string;
  content?: string;
  updatedAt?: string;
  imageUrl?: string;
  imageHint?: string;
  imageSrcSet?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageVariants?: Record<string, { srcSet: string; width: number; height: number }>;
  tags?: string[];
  category?: { id: string; name: string; color?: string };
  readingTime?: number;
  pinned?: boolean;
  featured?: boolean;
  series?: string;
  seriesOrder?: number;
  pageTemplate?: import('./theme-pack').PageTemplate;
}

export interface ReaderAuthor {
  name: string;
  avatarUrl?: string;
  avatarHint?: string;
}

export type ArticleLink = Pick<ReaderArticle, 'slug' | 'title'>;

type ReaderTheme = { bodyFont: string; headlineFont: string };
const italic = ':ital,wght@0,400;0,700;1,400;1,700';
const variable = ':wght@300..700';

// A family can be used for either role. Only request variants that it provides.
// null denotes a CSS generic family, '' a web font with just its regular face.
export const readerFontGroups = {
  '中文': {
    'Noto Sans SC': variable, 'Noto Serif SC': variable,
    'ZCOOL XiaoWei': '', 'Ma Shan Zheng': '',
  },
  '无衬线': { 'PT Sans': italic, 'Space Grotesk': variable, Inter: italic, Roboto: italic },
  '衬线': { Lora: italic, Merriweather: italic },
  '系统字体': { 'system-ui': null, 'sans-serif': null, serif: null, monospace: null },
};
const fontVariants = new Map<string, string | null>(Object.values(readerFontGroups).flatMap(group => Object.entries(group)));

export const fontNamePattern = /^[\p{L}\p{N} ._-]{1,80}$/u;
function fontNames(theme: ReaderTheme) {
  const safe = (value: string, fallback: string) => fontNamePattern.test(value.trim()) ? value.trim() : fallback;
  return [safe(theme.bodyFont, 'PT Sans'), safe(theme.headlineFont, 'Space Grotesk')];
}

export function readerFontUrls(theme: ReaderTheme) {
  // Keep a missing custom family from breaking the other stylesheet.
  return [...new Set(fontNames(theme))].flatMap(name => {
    const variants = fontVariants.get(name);
    if (variants === null) return [];
    const family = encodeURIComponent(name).replace(/%20/g, '+');
    return ['https://fonts.googleapis.com/css2?family=' + family + (variants ?? '') + '&display=swap'];
  });
}

export function readerFonts(theme: ReaderTheme) {
  const [body, title] = fontNames(theme).map(name => fontVariants.get(name) === null ? name : '"' + name + '"');
  return { '--reader-body': body, '--reader-title': title } as import('react').CSSProperties;
}

// Dates on cards and in the archive should not move to another day on machines
// in different time zones. Keep the date recorded in the original ISO offset.
export function dateLabel(value: string) {
  return value.slice(0, 10);
}

// getArticles() returns publication order. Keep that order for ties, including
// when two articles share a timestamp. Only the home listing promotes pins.
export function homeOrder<T extends ReaderArticle>(articles: readonly T[]): T[] {
  return [...articles.filter(a => a.pinned), ...articles.filter(a => !a.pinned)];
}

export function recentUpdates<T extends ReaderArticle>(articles: readonly T[], limit = 5) {
  return articles
    .filter(a => a.updatedAt && Date.parse(a.updatedAt) > Date.parse(a.publishedAt))
    .sort((a, b) => Date.parse(b.updatedAt!) - Date.parse(a.updatedAt!))
    .slice(0, limit);
}

export function getReadingLinks(current: ReaderArticle, articles: readonly ReaderArticle[]) {
  const index = articles.findIndex(a => a.slug === current.slug);
  const tags = new Set(current.tags);
  const seen = new Set([current.slug]);
  const related = articles.flatMap(article => {
    if (seen.has(article.slug)) return [];
    seen.add(article.slug);
    const matches = [...new Set(article.tags)].filter(tag => tags.has(tag)).length;
    const sameCategory = !!current.category && article.category?.id === current.category.id;
    return matches || sameCategory ? [{ article, matches }] : [];
  }).sort((a, b) => b.matches - a.matches).slice(0, 3).map(item => item.article);

  return {
    previous: index >= 0 ? articles[index + 1] : undefined,
    next: index > 0 ? articles[index - 1] : undefined,
    related,
    // Articles are already public and in publication order. Equal dates retain YAML order.
    seriesLinks: current.series ? articles
      .filter(item => item.series === current.series)
      .sort((a, b) => (a.seriesOrder ?? Infinity) - (b.seriesOrder ?? Infinity)
        || Date.parse(a.publishedAt) - Date.parse(b.publishedAt))
      .map(({ title, slug }) => ({ title, slug })) : undefined,
  };
}

export function archiveGroups(articles: readonly ReaderArticle[]) {
  const years = new Map<string, Map<string, ReaderArticle[]>>();
  for (const article of articles) {
    const [year, month] = dateLabel(article.publishedAt).split('-');
    const months = years.get(year) ?? new Map<string, ReaderArticle[]>();
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(article);
    years.set(year, months);
  }
  return years;
}

export function tagCounts(articles: readonly ReaderArticle[]) {
  const counts = new Map<string, number>();
  for (const article of articles) {
    for (const name of new Set(article.tags)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || compareLabels(a[0], b[0]));
}

export type SearchMode = 'auto' | 'exact' | 'fuzzy';

export function searchMode(value: string | null): SearchMode {
  return value === 'exact' || value === 'fuzzy' ? value : 'auto';
}

export function canFuzzySearch(query: string) {
  const term = query.trim().normalize('NFC');
  return term.length <= 32 && Array.from(term).length >= 3;
}

// Do not treat a partial or malformed download as an empty result set.
export function isSearchIndex(value: unknown): value is ReaderArticle[] {
  return Array.isArray(value) && value.every(article =>
    article && typeof article.slug === 'string' && article.slug.length > 0 &&
    typeof article.title === 'string' && typeof article.publishedAt === 'string' &&
    (article.excerpt == null || typeof article.excerpt === 'string') &&
    (article.content == null || typeof article.content === 'string') &&
    (article.tags == null || Array.isArray(article.tags) &&
      article.tags.every((tag: unknown) => typeof tag === 'string')));
}

export function needsFuzzySearch(query: string, mode: SearchMode, exactCount: number) {
  return canFuzzySearch(query) && (mode === 'fuzzy' || (mode === 'auto' && exactCount === 0));
}

export function searchPageUrl(query: string, sort: 'relevance' | 'date', page = 1, mode: SearchMode = 'auto') {
  const params = new URLSearchParams({ q: query, sort });
  if (page > 1) params.set('page', String(page));
  if (mode !== 'auto') params.set('match', mode);
  return '/search?' + params;
}

export function searchArticles<T extends ReaderArticle>(articles: T[], query: string, sort: 'relevance' | 'date') {
  const fold = (value: string) => value.normalize('NFC').toLowerCase();
  const term = fold(query.trim());
  if (!term) return [];
  const matches = articles.flatMap(article => {
    const title = fold(article.title);
    const excerpt = article.excerpt ?? '';
    const content = (article.content ?? '').normalize('NFC');
    const lowered = content.toLowerCase();
    const index = lowered.indexOf(term);
    const inExcerpt = fold(excerpt).includes(term);
    let score = 0;
    if (title.includes(term)) score += title === term ? 100 : 40;
    if (fold(article.slug).includes(term)) score += 30;
    if (article.tags?.some(tag => fold(tag).includes(term))) score += 20;
    if (inExcerpt) score += 10;
    if (index >= 0) score += 1;
    if (!score) return [];
    let snippet = excerpt;
    if (!inExcerpt && index >= 0) {
      const offset = Array.from(lowered.slice(0,index)).length;
      const start = Math.max(0, offset - 72);
      const end = offset + Array.from(term).length + 72;
      const chars = Array.from(content);
      snippet = (start ? '…' : '') + chars.slice(start,end).join('') + (end < chars.length ? '…' : '');
    }
    return [{ article, score, snippet }];
  });
  return matches.sort((a, b) =>
    (sort === 'relevance' ? b.score - a.score : 0) ||
    Date.parse(b.article.publishedAt) - Date.parse(a.article.publishedAt)
  );
}
