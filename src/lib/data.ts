import { promises as fs } from 'fs';
import type { SiteSettings, Article, Category, FriendLinkSettings } from './types';
import { loadFriendLinks, loadSiteDocument, loadSiteSettings } from './content-config';
import { resolveArticleContentPath } from './article-content';
import { calculateReadingTime } from './utils';

// This file uses filesystem APIs, so it should only be imported on the server.
// To use its functions on the client, you must wrap them in a client-side
// data-fetching hook (like useEffect) or pass the data as props from a
// Server Component.

// --- API 函数 ---

// 模拟API延迟
const delay = (ms: number) => new Promise(res => setTimeout(res, ms));

export async function getSiteSettings(): Promise<SiteSettings> {
  await delay(50);
  return loadSiteSettings();
}

export async function getArticles(): Promise<Article[]> {
  await delay(50);
  const siteDoc = await loadSiteDocument();
  const settings = await getSiteSettings();
  const categoriesById = new Map(settings.categories.map(cat => [cat.id, cat]));

  const articlesWithCategories = siteDoc.articles.map(article => {
    const category = article.categoryId ? categoriesById.get(article.categoryId) : undefined;
    return { ...article, category };
  });

  // 加载每篇文章的内容并计算阅读时间
  const articlesWithReadingTime: Article[] = [];
  for (const article of articlesWithCategories) {
    let content = '';
    if (article.contentPath) {
      try {
        content = await fs.readFile(resolveArticleContentPath(article.contentPath), 'utf-8');
      } catch {
        // 如果文件不存在，忽略错误
      }
    }
    const readingTime = calculateReadingTime(content || article.excerpt || '');
    articlesWithReadingTime.push({ ...article, content, readingTime });
  }

  return articlesWithReadingTime.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
}

export async function getArticle(idOrSlug: string): Promise<Article | undefined> {
  await delay(50);
  const [siteDoc, settings] = await Promise.all([loadSiteDocument(), loadSiteSettings()]);
  const articleMeta = siteDoc.articles.find(a => a.id === idOrSlug || a.slug === idOrSlug);

  if (!articleMeta || !articleMeta.contentPath) {
    return undefined;
  }

  try {
    const content = await fs.readFile(resolveArticleContentPath(articleMeta.contentPath), 'utf-8');
    const readingTime = calculateReadingTime(content);
    const category = articleMeta.categoryId
      ? settings.categories.find((item) => item.id === articleMeta.categoryId)
      : undefined;

    return {
      ...articleMeta,
      category,
      content,
      readingTime,
    };
  } catch (error) {
    console.error(`Error reading article content for ${idOrSlug}:`, error);
    return undefined;
  }
}

export async function getCategory(slug: string): Promise<Category | undefined> {
    const settings = await getSiteSettings();
    return settings.categories.find(c => c.id === slug);
}

export async function getFriendLinks(): Promise<FriendLinkSettings> {
  await delay(50);
  return loadFriendLinks();
}
