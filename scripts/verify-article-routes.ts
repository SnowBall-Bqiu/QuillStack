import { effectiveModified } from '../src/lib/reader-locale';
import { tagAliases } from '../src/lib/tag-aliases';
import { tagPath } from '../src/lib/taxonomy';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { loadSiteDocumentSync, loadSiteSettingsSync } from '../src/lib/content-config';
import {
  buildArticlePath,
  buildCanonicalArticlePath,
} from '../src/lib/article-paths';
import { EMPTY_ARTICLE_ROUTE_SEGMENT } from '../src/lib/article-routes';
import { publishedArticles } from '../src/lib/publication';
import { escapeXml, sitemapEntries } from '../src/lib/discovery';
import type { ArticleMetadata } from '../src/lib/types';
import { staticOutputDirectory } from '../src/lib/static-output';

const outputRoot = path.resolve(staticOutputDirectory());

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function exportedFile(route: string, extension: 'html' | 'txt') {
  const decoded = decodeURIComponent(route);
  for (const name of new Set([route, decoded])) {
    const direct = path.resolve(outputRoot, `${name}.${extension}`);
    const index = path.resolve(outputRoot, name, `index.${extension}`);
    if (existsSync(direct)) return direct;
    if (existsSync(index)) return index;
  }
  return undefined;
}

function getExportedFile(route: string, extension: 'html' | 'txt'): string {
  const file = exportedFile(route, extension);
  assert(file, `缺少静态导出文件：/${route} (${extension})`);
  return file;
}

function exportedFileExists(route: string, extension: 'html' | 'txt'): boolean {
  return exportedFile(route, extension) !== undefined;
}

// Raw HTML readers and search crawlers must see the content in <main>.
// A streamed React fallback places the real article elsewhere with [hidden].
function visibleMain(html: string, route: string) {
  const main = /<main\b[^>]*\bid="reader-main"[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1];
  assert(main && !/^\s*<!--\$\?-->\s*<template\b/.test(main), '静态正文依赖脚本才能显示 /' + route);
  return main;
}

function readJsonLd(html: string): Record<string, unknown>[] {
  return Array.from(
    html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    (match) => JSON.parse(match[1]) as Record<string, unknown>
  );
}

function verifyRoute(route: string, canonicalUrl: string, article: ArticleMetadata, rssEnabled: boolean) {
  const htmlPath = getExportedFile(route, 'html');
  getExportedFile(route, 'txt');

  const html = readFileSync(htmlPath, 'utf-8');
  assert(visibleMain(html, route).includes('data-print-article='), '文章静态正文不可见 /' + route);
  assert((html.match(/<link rel="canonical"/g) ?? []).length === 1, `/${route} 的 canonical 应唯一`);
  assert(html.includes('type="application/rss+xml"') === rssEnabled, `/${route} 的 RSS 自动发现状态不正确`);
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
  assert(articleSchema.headline === article.title, `/${route} 指向了错误的文章`);
  assert(articleSchema.dateModified === effectiveModified(article), `/${route} 修改时间错误`);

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

  const sitemapPath = path.join(outputRoot, 'sitemap.xml');
  const rssPath = path.join(outputRoot, 'rss.xml');
  const sitemapEnabled = settings.sitemap?.enabled === true;
  const rssEnabled = settings.seo?.rss?.enabled !== false;
  const sitemap = sitemapEnabled ? readFileSync(sitemapPath, 'utf-8') : undefined;
  const rss = rssEnabled ? readFileSync(rssPath, 'utf-8') : undefined;
  const published = publishedArticles(siteDoc.articles);
  const home = visibleMain(readFileSync(getExportedFile('index', 'html'), 'utf8'), '');
  if (published.length) assert(home.includes('data-article-slug='), '首页未直接输出文章列表');
  const aliases = tagAliases(published.flatMap(article => article.tags));
  const tagFiles = new Set<string>();
  const size = settings.pagination.postsPerPage;
  for (const label of new Set(published.flatMap(article => article.tags))) {
    const members = published.filter(article => article.tags.includes(label));
    for (let offset = 0; offset < members.length; offset += size) {
      const route = tagPath(label, aliases).slice(1) + (offset ? '/page/' + (offset / size + 1) : '');
      const file = getExportedFile(route, 'html');
      getExportedFile(route, 'txt');
      const key = file.normalize('NFC').toUpperCase();
      assert(!tagFiles.has(key), '标签页文件名冲突 ' + route);
      tagFiles.add(key);
      const html = readFileSync(file, 'utf8');
      assert(html.includes('rel="canonical" href="' + siteUrl + '/' + route + '"'), '标签页主地址错误 ' + route);
      const actual = [...visibleMain(html,route).matchAll(/data-article-slug="([^"]+)"/g)].map(match => match[1]);
      const expected = members.slice(offset, offset + size).map(article => article.slug);
      assert(JSON.stringify(actual) === JSON.stringify(expected), '标签页文章不匹配 ' + route);
    }
  }
  const publicIds = new Set(published.map((article) => article.id));
  const index = JSON.parse(readFileSync(path.resolve(outputRoot, 'search-index.json'), 'utf8'));
  assert(Array.isArray(index) && index.length === published.length, '搜索索引数量与公开文章不一致');
  for (const [i, record] of index.entries()) {
    assert(record.id === published[i].id && record.slug === published[i].slug, '搜索索引文章不正确');
    assert(!('contentPath' in record) && !('draft' in record), '搜索索引包含后台字段');
  }
  const pages = publishedArticles(siteDoc.pages ?? []);
  const pageIds = new Set(pages.map(page=>page.id));
  for (const page of siteDoc.pages ?? []) {
    const route='pages/'+encodeURIComponent(page.slug);
    if (!pageIds.has(page.id)) {
      assert(!exportedFileExists(route,'html') && !exportedFileExists(route,'txt'), '未公开页面仍可访问 /'+route);
      continue;
    }
    const html=readFileSync(getExportedFile(route,'html'),'utf8');
    assert(visibleMain(html, route).includes('data-print-article='), '独立页面静态正文不可见 /' + route);
    assert(html.includes('rel="canonical" href="'+siteUrl+'/'+route+'"'), '独立页面主地址错误 /'+route);
  }
  if (sitemap) {
    const entries = sitemapEntries(published, settings, pages);
    assert((sitemap.match(/<loc>/g) ?? []).length === entries.length, '站点地图地址数量不正确');
    for (const entry of entries) {
      assert(sitemap.includes(`<loc>${escapeXml(siteUrl + entry.path)}</loc>`), `站点地图遗漏 ${entry.path}`);
      getExportedFile(entry.path.slice(1), 'html');
    }
  }
  const expectedCards = new Set(published.slice(0, settings.seo?.ogImageGenerationLimit ?? 10)
    .map((article) => `article-${article.slug}.jpg`));
  for (const file of readdirSync(path.resolve(outputRoot, 'og'))) {
    if (/^article-.+\.jpg$/.test(file)) {
      assert(expectedCards.delete(file), `不应公开分享图 ${file}`);
    }
  }
  assert(!expectedCards.size, `缺少分享图 ${Array.from(expectedCards).join(', ')}`);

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
    if (!publicIds.has(article.id)) {
      for (const route of [canonicalRoute, postsIdRoute, postSlugRoute, postIdRoute]) {
        assert(!exportedFileExists(route, 'html') && !exportedFileExists(route, 'txt'),
          `未公开文章仍可访问：/${route}`);
        const url = escapeXml(`${siteUrl}/${route}`);
        assert(!sitemap?.includes(`<loc>${url}</loc>`), `站点地图包含未公开文章：/${route}`);
        assert(!rss?.includes(`<link>${url}</link>`) && !rss?.includes(`<guid>${url}</guid>`),
          `RSS 包含未公开文章：/${route}`);
      }
      continue;
    }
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
      verifyRoute(route, canonicalUrl, article, rssEnabled);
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
