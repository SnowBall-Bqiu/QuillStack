import { readFile } from 'node:fs/promises';
import { renderOfflineBytes } from '../../scripts/offline-og';
import { loadSiteDocument, loadSiteSettings } from './content-config';
import { mapBounded } from './file-cache';
import { searchText } from './search-text';
import { readArticleBody, summarizeArticle } from './data';
import { generateRssXml, generateSitemapXml } from './feeds';
import { sitemapEntries } from './discovery';
import { publishedArticles } from './publication';
import { readerCategories } from './taxonomy';
import { readerIdentity, articleLocale } from './reader-locale';
import { ogImageSettingsSchema } from './types';

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const missing = () => new Response(null, { status: 404, headers });
const reply = (body: string | Uint8Array, type: string) =>
  new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    headers: { ...headers, 'Content-Type': type },
  });

// Re-check published metadata on every request. A withdrawal or change of
// slug must invalidate the full-text index immediately, even within an ISR
// interval. The short lifetime also handles edits to Markdown alone.
let search: { key: string; created: number; json: Promise<string> } | undefined;
const images = new Map<string, Promise<Uint8Array>>();
async function image(key: string, render: () => Promise<Uint8Array>) {
  const hit = images.get(key);
  if (hit) return hit;
  if (images.size >= 32) images.delete(images.keys().next().value!);
  const pending = render();
  images.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    if (images.get(key) === pending) images.delete(key);
    throw error;
  }
}

export async function readerAsset(asset: string) {
  if (asset === 'favicon.ico') {
    const icon = await readFile('public/favicon.ico').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return readFile('src/app/site-icon.ico');
    });
    return reply(icon, 'image/x-icon');
  }
  const [settings, doc] = await Promise.all([loadSiteSettings(), loadSiteDocument()]);
  const site = settings.seo?.siteUrl;
  const now = Date.now();
  const articles = publishedArticles(doc.articles, now);
  const categories = readerCategories(
    settings.categories,
    articles.map((a) => a.categoryId),
  );
  const groups = new Map(categories.map((c) => [c.id, c]));
  if (asset === 'search-index.json') {
    const key = JSON.stringify([articles, categories]);
    if (!search || search.key !== key || now < search.created || now - search.created >= 60_000) {
      const json = mapBounded(articles, 8, async (source) => {
        const body = await readArticleBody(source);
        return {
          ...summarizeArticle(source, body, groups.get(source.categoryId ?? '')),
          content: searchText(body),
        };
      }).then((rows) => JSON.stringify(rows));
      search = { key, created: now, json };
    }
    const current = search;
    try {
      return reply(await current.json, 'application/json; charset=utf-8');
    } catch (error) {
      if (search === current) search = undefined;
      throw error;
    }
  }
  if (asset === 'rss.xml')
    return !site || settings.seo?.rss?.enabled === false
      ? missing()
      : reply(generateRssXml(site, settings, articles), 'application/rss+xml; charset=utf-8');
  if (asset === 'sitemap.xml')
    return !site || !settings.sitemap?.enabled
      ? missing()
      : reply(
          generateSitemapXml(
            site,
            settings,
            sitemapEntries(articles, settings, publishedArticles(doc.pages ?? [], now)),
          ),
          'application/xml; charset=utf-8',
        );

  // Only render known public names. Do not map user input to filesystem paths.
  const identity = readerIdentity(settings);
  const style = ogImageSettingsSchema.parse(settings.ogImage ?? {});
  const card = async (fields: Omit<Parameters<typeof renderOfflineBytes>[0], 'filename'>) =>
    reply(
      await image(JSON.stringify([fields, style]), () =>
        renderOfflineBytes({ ...fields, filename: asset }, style),
      ),
      'image/jpeg',
    );
  if (asset === 'home.jpg')
    return card({
      label: settings.header.title,
      title: identity.title,
      description: identity.description,
      footer: style.slogan,
    });
  if (asset === 'default.jpg')
    return card({
      label: identity.author,
      title: identity.title,
      description: style.slogan,
      footer: settings.header.title,
    });
  const group = categories.find((c) => asset === 'category-' + c.id + '.jpg');
  if (group)
    return card({
      label: identity.title,
      title: group.name,
      description: identity.language === 'en' ? 'Categories' : '文章分类',
      footer: style.slogan,
      accent: group.color,
    });
  const post = articles
    .slice(0, settings.seo?.ogImageGenerationLimit ?? 10)
    .find((a) => asset === 'article-' + a.slug + '.jpg');
  if (!post) return missing();
  const category = groups.get(post.categoryId ?? '');
  const localized = readerIdentity(settings, articleLocale(settings.i18n, post.slug));
  return card({
    label: localized.title,
    title: post.title,
    description: post.excerpt,
    accent: category?.color,
    footer: [localized.author, category?.name, post.publishedAt.slice(0, 10)]
      .filter(Boolean)
      .join('  ·  '),
  });
}
