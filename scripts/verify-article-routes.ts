import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadSiteDocumentSync, loadSiteSettingsSync } from '../src/lib/content-config';
import {
  buildArticlePath,
  buildCanonicalArticlePath,
} from '../src/lib/article-paths';
import { EMPTY_ARTICLE_ROUTE_SEGMENT } from '../src/lib/article-routes';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function getExportedFile(route: string, extension: 'html' | 'txt'): string {
  const directPath = path.join(process.cwd(), 'out', `${route}.${extension}`);
  const indexPath = path.join(process.cwd(), 'out', route, `index.${extension}`);

  if (existsSync(directPath)) {
    return directPath;
  }

  if (existsSync(indexPath)) {
    return indexPath;
  }

  throw new Error(`缺少静态导出文件：/${route} (${extension})`);
}

function exportedFileExists(route: string, extension: 'html' | 'txt'): boolean {
  return (
    existsSync(path.join(process.cwd(), 'out', `${route}.${extension}`)) ||
    existsSync(path.join(process.cwd(), 'out', route, `index.${extension}`))
  );
}

function readJsonLd(html: string): Record<string, unknown>[] {
  return Array.from(
    html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    (match) => JSON.parse(match[1]) as Record<string, unknown>
  );
}

function verifyRoute(route: string, canonicalUrl: string, articleTitle: string) {
  const htmlPath = getExportedFile(route, 'html');
  getExportedFile(route, 'txt');

  const html = readFileSync(htmlPath, 'utf-8');
  assert(
    html.includes(`<link rel="canonical" href="${canonicalUrl}"/>`),
    `/${route} 的 canonical 不正确`
  );
  assert(
    html.includes(`<meta property="og:url" content="${canonicalUrl}"/>`),
    `/${route} 的 og:url 不正确`
  );

  const jsonLd = readJsonLd(html);
  const articleSchema = jsonLd.find((schema) => schema['@type'] === 'Article');
  assert(articleSchema, `/${route} 缺少 Article JSON-LD`);
  assert(articleSchema.url === canonicalUrl, `/${route} 的 Article JSON-LD URL 不正确`);

  const mainEntity = articleSchema.mainEntityOfPage as Record<string, unknown> | undefined;
  assert(mainEntity?.['@id'] === canonicalUrl, `/${route} 的 mainEntityOfPage 不正确`);
  assert(articleSchema.headline === articleTitle, `/${route} 指向了错误的文章`);

  const breadcrumbSchema = jsonLd.find((schema) => schema['@type'] === 'BreadcrumbList');
  assert(breadcrumbSchema, `/${route} 缺少 BreadcrumbList JSON-LD`);
  const breadcrumbItems = breadcrumbSchema.itemListElement as Record<string, unknown>[];
  assert(
    breadcrumbItems.at(-1)?.item === canonicalUrl,
    `/${route} 的文章面包屑 URL 不正确`
  );
}

function main() {
  const settings = loadSiteSettingsSync();
  const siteDoc = loadSiteDocumentSync();
  const siteUrl = settings.seo?.siteUrl?.replace(/\/$/, '');
  assert(siteUrl, 'settings.yaml 缺少 seo.siteUrl');

  const sitemapPath = path.join(process.cwd(), 'out', 'sitemap.xml');
  const rssPath = path.join(process.cwd(), 'out', 'rss.xml');
  const sitemapEnabled = settings.sitemap?.enabled === true;
  const rssEnabled = settings.seo?.rss?.enabled !== false;
  const sitemap = sitemapEnabled ? readFileSync(sitemapPath, 'utf-8') : undefined;
  const rss = rssEnabled ? readFileSync(rssPath, 'utf-8') : undefined;

  if (!sitemapEnabled) {
    assert(!existsSync(sitemapPath), 'Sitemap 已禁用，但静态导出中仍存在 sitemap.xml');
  }

  if (!rssEnabled) {
    assert(!existsSync(rssPath), 'RSS 已禁用，但静态导出中仍存在 rss.xml');
  }

  for (const prefix of ['post', 'posts'] as const) {
    const sentinelRoute = buildArticlePath(prefix, EMPTY_ARTICLE_ROUTE_SEGMENT).slice(1);
    assert(
      !exportedFileExists(sentinelRoute, 'html'),
      `内部空路由哨兵不应被导出：/${sentinelRoute}`
    );
    assert(
      !exportedFileExists(sentinelRoute, 'txt'),
      `内部空路由哨兵不应被导出：/${sentinelRoute}`
    );
  }

  let verifiedRouteCount = 0;

  for (const article of siteDoc.articles) {
    const canonicalUrl = `${siteUrl}${buildCanonicalArticlePath(article.slug)}`;
    const canonicalRoute = buildArticlePath('posts', article.slug).slice(1);
    const postsIdRoute = buildArticlePath('posts', article.id).slice(1);
    const postSlugRoute = buildArticlePath('post', article.slug).slice(1);
    const postIdRoute = buildArticlePath('post', article.id).slice(1);
    const routes = new Set([canonicalRoute]);

    if (settings.articleRoutes.postsId) {
      routes.add(postsIdRoute);
    }

    if (settings.articleRoutes.postSlug) {
      routes.add(postSlugRoute);
    }

    if (settings.articleRoutes.postId) {
      routes.add(postIdRoute);
    }

    for (const route of routes) {
      verifyRoute(route, canonicalUrl, article.title);
      verifiedRouteCount += 1;
    }

    for (const disabledRoute of [postsIdRoute, postSlugRoute, postIdRoute]) {
      if (routes.has(disabledRoute)) {
        continue;
      }

      assert(!exportedFileExists(disabledRoute, 'html'), `已关闭的路由仍被导出：/${disabledRoute}`);
      assert(!exportedFileExists(disabledRoute, 'txt'), `已关闭的路由仍被导出：/${disabledRoute}`);
    }

    if (sitemap) {
      assert(sitemap.includes(`<loc>${canonicalUrl}</loc>`), `sitemap 缺少 ${canonicalUrl}`);
    }

    if (rss) {
      assert(rss.includes(`<link>${canonicalUrl}</link>`), `RSS link 缺少 ${canonicalUrl}`);
      assert(rss.includes(`<guid>${canonicalUrl}</guid>`), `RSS guid 缺少 ${canonicalUrl}`);
    }

    for (const aliasUrl of [
      `${siteUrl}${buildArticlePath('posts', article.id)}`,
      `${siteUrl}${buildArticlePath('post', article.id)}`,
      `${siteUrl}${buildArticlePath('post', article.slug)}`,
    ]) {
      if (aliasUrl === canonicalUrl) {
        continue;
      }

      if (sitemap) {
        assert(!sitemap.includes(`<loc>${aliasUrl}</loc>`), `sitemap 不应包含别名 ${aliasUrl}`);
      }

      if (rss) {
        assert(!rss.includes(`<link>${aliasUrl}</link>`), `RSS link 不应包含别名 ${aliasUrl}`);
        assert(!rss.includes(`<guid>${aliasUrl}</guid>`), `RSS guid 不应包含别名 ${aliasUrl}`);
      }
    }
  }

  console.log(`✅ 文章路由校验通过：${verifiedRouteCount} 个静态访问地址`);
}

main();
