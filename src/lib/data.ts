import { publicActivity } from './activity';
import { mapBounded } from './file-cache';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { articleSummarySchema, type Article, type ArticleMetadata, type Category } from './types';
import { articleLookup, localContentSource, type ContentSource } from './content-source';
import { coverFields, type ArticleImages } from './image-variants';
import { calculateReadingTime } from './utils';
import { readerCategories } from './taxonomy';
import { tagAliases } from './tag-aliases';
import { publicationTime, publishedArticles } from './publication';
import { staticRouteValue } from './article-paths';
import { routeSegment } from './server-visibility';

export const readArticleBody = localContentSource.body;

export function summarizeArticle(
  source: ArticleMetadata,
  content: string,
  category?: Category,
  images?: ArticleImages,
): Article {
  return {
    ...articleSummarySchema.parse({
      ...source,
      category,
      readingTime: calculateReadingTime(content || source.excerpt),
    }),
    ...coverFields(images?.cover),
  };
}

async function buildArticleIndex(provider:ContentSource, instant:number, frozen:boolean) {
  const [doc, source, images] = await Promise.all([
    provider.document(), provider.settings(), provider.images?.(),
  ]);
  const articles = publishedArticles(doc.articles, instant);
  const lookup = articleLookup(articles);
  const settings = {
    ...source, i18n: source.i18n && { ...source.i18n },
    categories: readerCategories(source.categories, articles.map(a=>a.categoryId)),
    tagAliases: tagAliases(articles.flatMap(a=>a.tags)),
  };
  if (settings.i18n?.posts?.length) {
    const published = new Set(articles.map(a=>a.slug));
    settings.i18n.posts = settings.i18n.posts.filter(pair=>published.has(pair.zh) && published.has(pair.en));
  }
  // Moving past a scheduled publication invalidates the index even if no
  // files have changed. A clock rollback also forces a fresh visibility check.
  let expires = Infinity;
  for (const item of doc.articles) {
    const at = Date.parse(item.publishedAt);
    if (!item.draft && item.status !== 'draft' && at > instant) expires = Math.min(expires,at);
  }
  const categories = new Map(settings.categories.map(c=>[c.id,c]));
  const summarize = (item:ArticleMetadata, body:string) =>
    summarizeArticle(item, body, categories.get(item.categoryId ?? ''), images?.[item.id]);
  const summaries = () => mapBounded(articles,8,async item=>summarize(item,await provider.body(item)));
  let saved:Promise<Article[]> | undefined;
  return {
    settings, instant, expires,
    summaries: () => frozen ? (saved ??= summaries()) : summaries(),
    async detail(key:string):Promise<Article|undefined> {
      const item = lookup(staticRouteValue(key));
      if (!item) return;
      const content = await provider.body(item);
      return { ...summarize(item,content), content, imageVariants:structuredClone(images?.[item.id]?.inline) };
    },
  };
}

export function createContentReader(provider:ContentSource, clock:()=>number=publicationTime) {
  let cache:{revision:string; data:ReturnType<typeof buildArticleIndex>} | undefined;
  async function current() {
    const frozen = !!provider.frozen?.();
    const instant = clock();
    const revision = frozen ? 'fixed:'+instant : await provider.revision?.();
    if (revision === undefined) return buildArticleIndex(provider,instant,false);
    if (cache?.revision === revision) {
      const hit = await cache.data;
      if (hit.instant <= instant && instant < hit.expires) return hit;
    }
    const data = buildArticleIndex(provider,instant,frozen);
    cache = {revision,data};
    try { return await data; }
    catch (error) {
      if (cache?.data === data) cache=undefined;
      throw error;
    }
  }

  return {
    async getSiteSettings() { return structuredClone((await current()).settings); },
    async getArticles():Promise<Article[]> { return structuredClone(await (await current()).summaries()); },
    async getArticle(key:string) { return (await current()).detail(key); },
    async getRoutedArticle(value:string,prefix:'post'|'posts') {
      const key = routeSegment(value);
      const index = await current();
      const article = await index.detail(key);
      if (!article) return;
      const rules = index.settings.articleRoutes;
      const allowed = prefix === 'posts'
        ? key === article.slug || rules.postsId && key === article.id
        : rules.postSlug && key === article.slug || rules.postId && key === article.id;
      if (allowed) return article;
    },
    async getCategory(slug:string) {
      return structuredClone((await current()).settings.categories.find(c=>c.id===slug));
    },
    async getFriendLinks() { return provider.friends(); },
    async getAboutContent() {
      const content = await provider.about?.();
      if (content !== undefined) return content;
      const settings = (await current()).settings;
      return [settings.header.bio,settings.siteDescription].filter(Boolean).join('\n\n');
    },
  };
}

export const {getSiteSettings,getArticles,getArticle,getRoutedArticle,getCategory,getFriendLinks,getAboutContent} =
  createContentReader(localContentSource);

export async function readActivitySnapshot(articles: Article[]) {
  try {
    const raw = await readFile(path.join(process.cwd(), 'content', 'reader-activity.json'), 'utf8');
    return publicActivity(JSON.parse(raw), articles);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('无法读取 content/reader-activity.json，已略过首页互动摘要。');
    }
  }
}
