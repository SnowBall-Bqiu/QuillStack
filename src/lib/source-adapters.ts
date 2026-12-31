import { z } from 'zod';
import { cmsMarkdown, cmsMediaLink } from './source-media';
import { serviceOrigin } from './reader-services';
import { type ContentSource } from './content-source';
import { mapBounded } from './file-cache';
import { publishedArticles, isPublished } from './publication';
import {
  siteDocSchema,
  articleMetadataSchema,
  readerSettingsSchema,
  readerFriendsSchema,
  type ArticleMetadata,
} from './types';

const entry = articleMetadataSchema
  .strip()
  .omit({ contentPath: true })
  .extend({ content: z.string() });

// Old snapshots can omit articleRoutes, like local YAML. A CMS runtime may
// supply only seo.siteUrl when no SEO section was saved. Use the same image
// fallback as the public CMS, keeping all explicit values under validation.
function snapshotSettings(origin?: string) {
  const seo = readerSettingsSchema.shape.seo.unwrap();
  return readerSettingsSchema.extend({
    articleRoutes: readerSettingsSchema.shape.articleRoutes.default({}),
    seo: seo.extend({
      siteUrl: origin ? seo.shape.siteUrl.default(origin) : seo.shape.siteUrl,
      fallbackOgImage: seo.shape.fallbackOgImage.optional(),
    }).optional(),
  }).transform(({ seo: supplied, ...settings }) => ({
    ...settings,
    seo: supplied || origin
      ? seo.parse({ siteUrl: origin, fallbackOgImage: settings.header.heroImageUrl, ...supplied })
      : undefined,
  }));
}

export const contentBundleSchema = z.object({
  version: z.literal(1),
  settings: snapshotSettings(),
  friends: readerFriendsSchema,
  articles: z.array(entry),
  pages: z.array(entry).default([]),
  about: z.string().optional(),
});
export type ContentBundle = z.infer<typeof contentBundleSchema>;

// Extension fields have already been stripped. Check the remaining structured
// destinations without inspecting prose or printing credentials in diagnostics.
function checkPublicLinks(value: unknown, path: string) {
  if (typeof value === 'string') {
    if (!value.includes('@') || !/(?:url|href|avatar|logoIcon|fallbackOgImage)$/i.test(path)) return;
    let url: URL;
    try {
      url = new URL(value, 'https://site.invalid/');
    } catch {
      return;
    }
    if (url.username || url.password) throw new Error(path + ' 不能在公开地址中包含账号或密码');
  } else if (Array.isArray(value)) {
    value.forEach((child, i) => checkPublicLinks(child, path + '.' + i));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) checkPublicLinks(child, path + '.' + key);
  }
}

// Never trust a file path supplied by an external provider. Route-safe IDs and
// separate directories keep articles and standalone pages independent.
export function jsonContentSource(input: unknown): ContentSource {
  const parsed = contentBundleSchema.parse(input);
  const bodies = new Map<string, string>();
  function rows(group: 'articles' | 'pages') {
    return parsed[group].map(({ content, ...metadata }) => {
      const contentPath =
        'content/' + (group === 'articles' ? 'doc' : 'pages') + '/' + metadata.id + '.md';
      bodies.set(contentPath, content);
      return { ...metadata, contentPath };
    });
  }
  const doc = siteDocSchema.parse({ articles: rows('articles'), pages: rows('pages') });
  return {
    async settings() {
      return structuredClone(parsed.settings);
    },
    async document() {
      return structuredClone(doc);
    },
    async friends() {
      return structuredClone(parsed.friends);
    },
    async about() {
      return parsed.about;
    },
    async revision() {
      return 'snapshot';
    },
    async body(item) {
      const body = bodies.get(item.contentPath);
      if (body === undefined) throw new Error('找不到正文 ' + item.id);
      return body;
    },
  };
}

export async function publicBundle(
  source: ContentSource,
  now = Date.now(),
): Promise<ContentBundle> {
  const current = () => (source.exportRevision ? source.exportRevision(now) : source.revision?.());
  const revision = await current();
  const [doc, settings, friends, about] = await Promise.all([
    source.document(),
    source.settings(),
    source.friends(),
    source.about?.(),
  ]);
  const parseRows = (items: ArticleMetadata[]) =>
    mapBounded(publishedArticles(items, now), 6, async (item) =>
      entry.parse({ ...item, content: await source.body(item) }),
    );
  const [articles, pages] = await Promise.all([
    parseRows(doc.articles),
    parseRows(doc.pages ?? []),
  ]);
  if (revision !== (await current())) throw new Error('导出期间数据已更新，请重新导出');
  const bundle = contentBundleSchema.parse({
    version: 1,
    settings,
    friends,
    articles,
    pages,
    about,
  });
  const slugs = new Set(articles.map((a) => a.slug));
  if (bundle.settings.i18n?.posts) {
    bundle.settings.i18n.posts = bundle.settings.i18n.posts.filter(
      (p) => slugs.has(p.zh) && slugs.has(p.en),
    );
  }
  checkPublicLinks(bundle.settings, 'settings');
  checkPublicLinks(bundle.friends, 'friends');
  for (const key of ['articles', 'pages'] as const) {
    bundle[key].forEach((item, i) => checkPublicLinks(item.imageUrl, key + '.' + i + '.imageUrl'));
  }
  return bundle;
}

const listing = z
  .array(articleMetadataSchema.pick({ title: true, slug: true, publishedAt: true }).strip())
  .max(100_000);
const manifest = z.object({ content: z.string() });
async function jsonResponse(response: Response) {
  if (!response.ok || !response.body)
    throw new Error('无法获取 CMS 公开内容，HTTP ' + response.status);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0,
    text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 16 * 1024 * 1024) throw new Error('CMS 单次返回超过 16 MiB');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Only public read endpoints on the explicit origin are used. In particular,
// no admin token, database password or cookies enter the generated project.
export async function cmsContentSource(
  base: string,
  request: typeof fetch = fetch,
): Promise<ContentSource> {
  const origin = serviceOrigin(base);
  if (!origin) throw new Error('请输入 HTTPS 的 CMS 根地址，本机调试可使用 localhost');
  const query = (path: string) =>
    request(origin + '/api/public/' + path, {
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20_000),
      headers: { accept: 'application/json' },
    });
  const get = async (path: string) => jsonResponse(await query(path));
  const config = await query('settings');
  const revision = config.headers.get('x-quillstack-snapshot');
  const [settings, friends, about, articles, pages] = await Promise.all([
    jsonResponse(config).then((v) => snapshotSettings(origin).parse(v)),
    get('friends').then((v) => readerFriendsSchema.parse(v)),
    get('about').then((v) => manifest.parse(v)),
    get('archives').then((v) => listing.parse(v)),
    get('pages').then((v) => listing.parse(v)),
  ]);
  const media = (url: string) => (/^\/(?!\/)/.test(url) ? origin + url : url);
  const markdown = (body: string) => cmsMarkdown(body, origin);
  const groups = (rows: typeof articles, page: boolean) =>
    mapBounded(rows, 4, async (row) => {
      const slug = encodeURIComponent(row.slug);
      const item = entry.parse(
        await get(page ? 'pages/' + slug : 'articles/resolve?prefix=posts&key=' + slug),
      );
      if (
        item.slug !== row.slug ||
        item.title !== row.title ||
        item.publishedAt !== row.publishedAt ||
        !isPublished({ ...item, contentPath: '' }, Date.now())
      )
        throw new Error('导出中内容状态或版本变化，请重试');
      if (item.imageUrl) item.imageUrl = media(item.imageUrl);
      item.content = markdown(item.content);
      return item;
    });
  settings.header.heroImageUrl = media(settings.header.heroImageUrl);
  settings.header.avatarUrl = media(settings.header.avatarUrl);
  settings.author.avatarUrl = media(settings.author.avatarUrl);
  const resolveLinks = (items: typeof settings.navigation) => {
    for (const item of items) {
      if (item.href) item.href = cmsMediaLink(item.href, origin);
      if (item.items) resolveLinks(item.items);
    }
  };
  resolveLinks(settings.navigation);
  const footer = settings.footer;
  if (footer.brandHref) footer.brandHref = cmsMediaLink(footer.brandHref, origin);
  if (footer.rssHref) footer.rssHref = cmsMediaLink(footer.rssHref, origin);
  resolveLinks(footer.socialLinks);
  resolveLinks(footer.legalLinks);
  for (const section of footer.linkSections) resolveLinks(section.links);
  if (settings.branding?.logoUrl) settings.branding.logoUrl = media(settings.branding.logoUrl);
  if (settings.branding?.faviconUrl)
    settings.branding.faviconUrl = media(settings.branding.faviconUrl);
  if (settings.footer.logoIcon) settings.footer.logoIcon = media(settings.footer.logoIcon);
  if (settings.seo?.fallbackOgImage)
    settings.seo.fallbackOgImage = media(settings.seo.fallbackOgImage);
  for (const season of Object.values(settings.theme.seasons ?? {})) {
    if (season?.heroImageUrl) season.heroImageUrl = media(season.heroImageUrl);
  }
  for (const link of friends.links) link.avatar = media(link.avatar);
  const snapshot = jsonContentSource({
    version: 1,
    settings,
    friends,
    about: markdown(about.content),
    articles: await groups(articles, false),
    pages: await groups(pages, true),
  });
  // Older CMS instances have no snapshot header. They retain the per-item
  // checks above. Never expose this version in a bundle or generated project.
  if (revision) {
    const check = await query('settings');
    await check.body?.cancel();
    if (!check.ok || check.headers.get('x-quillstack-snapshot') !== revision) {
      throw new Error('导出期间 CMS 内容已更新，请重新导出');
    }
  }
  return snapshot;
}
