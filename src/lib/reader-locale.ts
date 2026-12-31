import type { Languages, SiteSettings } from './types';

export type ReaderLocale = 'zh-CN' | 'en';

export function defaultLocale(languages?: Languages): ReaderLocale {
  return languages?.enabled && languages.defaultLanguage === 'en' ? 'en' : 'zh-CN';
}

// Article language is a property of the original, independent of the visitor's UI.
export function articleLocale(languages?: Languages, slug?: string): ReaderLocale {
  const pair = languages?.enabled && slug && languages.posts?.find(p => p.en === slug || p.zh === slug);
  return pair ? (pair.en === slug ? 'en' : 'zh-CN') : defaultLocale(languages);
}

export function readerIdentity(settings: Pick<SiteSettings, 'i18n' | 'siteTitle' | 'siteDescription' | 'author'>,
  language = defaultLocale(settings.i18n)) {
  const en = language === 'en' && settings.i18n?.enabled ? settings.i18n.en : undefined;
  return {
    language,
    title: en?.siteTitle?.trim() || settings.siteTitle,
    description: en?.siteDescription?.trim() || settings.siteDescription,
    author: en?.author?.trim() || settings.author.name,
  };
}

// Use the authored calendar date, even if converting to UTC would change the day.
export function readerDate(iso: string, language: ReaderLocale) {
  const date = new Date(iso.slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(language === 'en' ? 'en-US' : language, {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
  }).format(date);
}

export function effectiveModified({ publishedAt, updatedAt }: { publishedAt: string; updatedAt?: string }) {
  return updatedAt && Date.parse(updatedAt) > Date.parse(publishedAt) ? updatedAt : publishedAt;
}

const sections = {
  '/archives': ['文章归档', 'Archives'],
  '/about': ['关于', 'About'],
  '/category': ['文章分类', 'Categories'],
  '/friends': ['友情链接', 'Friends'],
  '/tags': ['标签云', 'Tags'],
  '/search': ['搜索', 'Search'],
};
export function sectionTitle(languages: Languages | undefined, path: string): string | undefined {
  if (!Object.hasOwn(sections, path)) return;
  return sections[path as keyof typeof sections][defaultLocale(languages) === 'en' ? 1 : 0];
}

export function categoryLabel(languages: Languages | undefined, id: string, text: string, locale = defaultLocale(languages)) {
  if (locale !== 'en') return text;
  return languages?.en?.categories?.find(item => item.id === id)?.label.trim()
    || (text === '未分类（' + id + '）' ? 'Uncategorized (' + id + ')' : text);
}
