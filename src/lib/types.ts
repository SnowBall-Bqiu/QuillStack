import { z } from 'zod';
import { layoutFields, pageTemplates } from './theme-pack';
import { readerServicesSchema } from './reader-service-settings';
export { readerServicesSchema, type ReaderServices } from './reader-service-settings';
import {
  isPortableArticleRouteSegment,
  normalizeArticleRouteSegment,
} from './article-paths';
import { resolveArticleContentPath } from './article-content';
import { isFooterHref, isFooterImage } from './footer';

const absoluteUrlSchema = z.string().url();

export const imageSourceSchema = z.string().refine(
  (value) =>
    /^\/(?!\/)/.test(value) ||
    (/^https?:\/\//i.test(value) && absoluteUrlSchema.safeParse(value).success),
  { message: 'Expected a valid HTTP(S) URL or root-relative path' }
);

export const isoDateTimeSchema = z.string()
  .transform(value => value.replace(/^(\d{4}-\d\d-\d\d)[t ]/, '$1T').replace(/z$/, 'Z'))
  .pipe(z.string().datetime({ offset: true }))
  .refine((value) => Number.isFinite(Date.parse(value)), '时间需要有效的 ISO 8601 时区');

export type NavigationItem = {
  id: string;
  label: string;
  href?: string;
  items?: NavigationItem[];
};

export const navigationItemSchema: z.ZodType<NavigationItem> = z.lazy(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    href: z.string().optional(),
    items: z.array(navigationItemSchema).optional(),
  }).passthrough().refine((item) => Boolean(item.href) || Boolean(item.items?.length), {
    message: 'Navigation item must include href or items',
  })
);

export const headerSettingsSchema = z.object({
  heroImageUrl: imageSourceSchema,
  heroImageHint: z.string(),
  avatarUrl: imageSourceSchema,
  avatarHint: z.string(),
  title: z.string(),
  bio: z.string(),
}).passthrough();

export const authorSettingsSchema = z.object({
  name: z.string(),
  avatarUrl: imageSourceSchema,
  avatarHint: z.string(),
}).passthrough();

const footerHrefSchema = z.string().refine(
  value => !value.trim() || isFooterHref(value),
  '请使用站内路径、相对链接、HTTP(S)、mailto 或 tel 地址'
);

const footerLinkSchema = z.object({
  id: z.string(),
  label: z.string(),
  href: footerHrefSchema,
}).passthrough();

const footerSectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  links: z.array(footerLinkSchema),
}).passthrough();

export const footerSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  showHalo: z.boolean().optional(),
  showRss: z.boolean().optional(),
  text: z.string(),
  brandName: z.string(),
  brandHref: footerHrefSchema.optional(),
  brandDescription: z.string(),
  logoIcon: z.string().refine(
    value => !value || isFooterImage(value) || (!/[/:?#]/.test(value) && isFooterHref(value)),
    '请使用图标名、站内根路径或 HTTP(S) 图片地址'
  ).optional().default('Code'),
  rssLabel: z.string().optional(),
  rssHref: footerHrefSchema.optional(),
  madeIn: z.string(),
  socialLinks: z.array(footerLinkSchema),
  linkSections: z.array(footerSectionSchema),
  legalLinks: z.array(footerLinkSchema),
}).passthrough();


export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];

const artworkSourceSchema = z.string().refine(value => {
  if (value === '') return true;
  if (value.trim() !== value || /[\\\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^\/(?!\/)/.test(value)) return true;
  try {
    return /^https?:\/\/[^/]/i.test(value) && Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}, '请留空或使用站内根路径、完整的 HTTP(S) 图片地址');

const accentColorSchema = z.string().regex(/^#[\da-f]{6}$/i, '请输入 #RRGGBB 格式的颜色');
export const siteBrandingSettingsSchema = z.object({
  logoUrl: artworkSourceSchema.optional(),
  faviconUrl: artworkSourceSchema.optional(),
}).passthrough();

export const seasonSettingsSchema = z.object({
  primaryColor: accentColorSchema.optional(),
  heroImageUrl: artworkSourceSchema.optional(),
}).passthrough();

export const themeSettingsSchema = z.object({
  ...layoutFields,
  bodyFont: z.string(),
  headlineFont: z.string(),
  primaryColor: accentColorSchema.optional(),
  season: z.enum(['default', 'auto', ...SEASONS]).optional(),
  seasons: z.object({
    spring: seasonSettingsSchema.optional(),
    summer: seasonSettingsSchema.optional(),
    autumn: seasonSettingsSchema.optional(),
    winter: seasonSettingsSchema.optional(),
  }).strict().optional(),
}).passthrough();

export const generalSettingsSchema = z.object({
  siteTitle: z.string(),
  siteDescription: z.string(),
}).passthrough();

export const categorySchema = z.object({
  id: z.string().refine(isPortableArticleRouteSegment, '分类 ID 必须是可移植的单个路径段'),
  name: z.string(),
  color: z.string(),
}).passthrough();

export const paginationSettingsSchema = z.object({
  postsPerPage: z.number().int().positive().max(1000),
}).passthrough();

export const articleRoutesSettingsSchema = z.object({
  postsId: z.boolean().default(false),
  postSlug: z.boolean().default(false),
  postId: z.boolean().default(false),
}).passthrough();

export const backToTopSettingsSchema = z.object({
  showAfter: z.number().nonnegative().default(400),
}).passthrough();

export const seoSettingsSchema = z.object({
  // Check the original spelling before URL parsing collapses paths like /a/..
  // and use the same canonical host spelling for HTML, RSS and the sitemap.
  siteUrl: z.string().url().refine(
    (value) => /^https?:\/\/[^/?#@\\\s\x00-\x1f\x7f]+\/*$/i.test(value) && !/:\/*$/.test(value),
    '请使用 HTTP(S) 域名根地址，不能包含子目录、凭据、查询参数或片段',
  ).transform((value) => new URL(value).origin),
  ogImageGenerationLimit: z.number().int().nonnegative().default(10),
  ogImageCacheLimit: z.number().int().nonnegative().safe().optional(),
  fallbackOgImage: imageSourceSchema,
  twitterHandle: z.string().optional(),
  keywords: z.array(z.string()).default([]),
  rss: z.object({
    enabled: z.boolean().default(true),
    title: z.string().optional(),
    description: z.string().optional(),
  }).passthrough().optional(),
}).passthrough();

export const ogImageSettingsSchema = z.object({
  slogan: z.string().default('技术 · 生活 · 分享'),
  primaryColor: z.string().default('#3b82f6'),
  backgroundColor: z.string().default('#0f172a'),
  gradientEndColor: z.string().default('#1e293b'),
  textColor: z.string().default('#f8fafc'),
  secondaryTextColor: z.string().default('#94a3b8'),
  tertiaryTextColor: z.string().default('#64748b'),
}).passthrough();

export const sitemapSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  changefreq: z.enum(['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never']).default('weekly'),
  priority: z.number().min(0).max(1).default(0.7),
}).passthrough();

const translatedLabels = z.array(z.object({ id: z.string(), label: z.string() }));
const translationSlug = z.string().refine(isPortableArticleRouteSegment, '请选择有效的文章 slug');
export const languagesSchema = z.object({
  enabled: z.boolean().optional(),
  defaultLanguage: z.enum(['zh-CN', 'en']).optional(),
  en: z.object({
    siteTitle:z.string().optional(), siteDescription:z.string().optional(), heroTitle:z.string().optional(),
    bio:z.string().optional(), author:z.string().optional(), footerName:z.string().optional(),
    footerDescription:z.string().optional(), footerText:z.string().optional(),
    navigation:translatedLabels.optional(), categories:translatedLabels.optional(),
  }).optional(),
  posts: z.array(z.object({zh:translationSlug, en:translationSlug})).refine(rows => {
    const slugs=rows.flatMap(p=>[p.zh,p.en]);
    return new Set(slugs).size===slugs.length;
  },'每篇文章只能参与一次中英文配对').optional(),
});
export type Languages = z.infer<typeof languagesSchema>;

export const siteSettingsSchema = generalSettingsSchema.extend({
  i18n: languagesSchema.optional(),
  readerServices: readerServicesSchema.optional(),
  navigation: z.array(navigationItemSchema),
  header: headerSettingsSchema,
  author: authorSettingsSchema,
  footer: footerSettingsSchema,
  branding: siteBrandingSettingsSchema.optional(),
  theme: themeSettingsSchema,
  categories: z.array(categorySchema).superRefine((categories, context) => {
    const ids = new Set<string>();
    categories.forEach(({ id }, index) => {
      const key = normalizeArticleRouteSegment(id);
      if (ids.has(key)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'id'], message: '分类 ID 重复' });
      }
      ids.add(key);
    });
  }),
  pagination: paginationSettingsSchema,
  featured: z.object({ enabled: z.boolean().default(true) }).passthrough().optional(),
  articleRoutes: articleRoutesSettingsSchema.default({}),
  backToTop: backToTopSettingsSchema.optional(),
  seo: seoSettingsSchema.optional(),
  ogImage: ogImageSettingsSchema.optional(),
  sitemap: sitemapSettingsSchema.optional(),
}).passthrough();

const articleRouteSegmentSchema = z.string()
  .min(1, '文章路由标识不能为空')
  .refine(
    isPortableArticleRouteSegment,
    '文章路由标识只能包含字母、数字、点、短横线、下划线或波浪线，必须以字母或数字开头、不能以点结尾，也不能使用 Windows 保留设备名'
  );

const articleContentPathSchema = z.string().superRefine((value, context) => {
  try {
    resolveArticleContentPath(value);
  } catch (error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : '文章 contentPath 无效',
    });
  }
});

export const articleMetadataSchema = z.object({
  id: articleRouteSegmentSchema,
  slug: articleRouteSegmentSchema,
  title: z.string().trim().min(1),
  contentPath: articleContentPathSchema,
  pageTemplate:z.enum(pageTemplates).optional(),
  draft: z.boolean().optional(),
  status: z.enum(['draft', 'scheduled', 'published']).optional(),
  pinned: z.boolean().optional(),
  featured: z.boolean().optional(),
  series: z.string().trim().min(1).max(100).refine(
    name => !/[\x00-\x1F\x7F-\x9F]/.test(name), '系列名称不能含控制字符'
  ).optional(),
  seriesOrder: z.number().int().min(1).max(1_000_000).optional(),
  publishedAt: isoDateTimeSchema,
  excerpt: z.string(),
  imageUrl: imageSourceSchema.optional(),
  imageHint: z.string().optional(),
  categoryId: z.string().optional(),
  updatedAt: isoDateTimeSchema.optional(),
  tags: z.array(z.string().trim().min(1).refine(
    (tag) => !/[\\/\x00-\x1F]/.test(tag) && tag !== '.' && tag !== '..',
    '标签不能包含路径分隔符或控制字符'
  )).default([]).transform((tags) => [...new Set(tags)]),
}).passthrough();

export const siteDocSchema = z.object({
  articles: z.array(articleMetadataSchema),
  pages: z.array(articleMetadataSchema).optional(),
}).passthrough().superRefine((siteDoc, context) => {
  const sources = new Set<string>();
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (const group of ['articles','pages'] as const) {
    (siteDoc[group] ?? []).forEach((item, index) => {
      if (item.seriesOrder !== undefined && !item.series) {
        context.addIssue({code:'custom',path:[group,index,'seriesOrder'],message:'设置系列顺序前请先填写系列名称'});
      }
      let file: string;
      try { file = resolveArticleContentPath(item.contentPath).normalize('NFC').toLowerCase(); }
      catch { return; } // The field schema reports invalid paths.
      if (sources.has(file)) context.addIssue({code:'custom', path:[group,index,'contentPath'], message:'正文路径重复'});
      sources.add(file);
      if (group === 'pages') {
        const id = normalizeArticleRouteSegment(item.id);
        const slug = normalizeArticleRouteSegment(item.slug);
        if (ids.has(id) || slugs.has(slug)) context.addIssue({code:'custom',path:[group,index],message:'独立页面的 ID 或地址重复'});
        ids.add(id);
        slugs.add(slug);
      }
    });
  }
  const identifiers = new Map<string, {
    articleIndex: number;
    field: 'id' | 'slug';
    identifier: string;
  }>();

  siteDoc.articles.forEach((article, articleIndex) => {
    (['id', 'slug'] as const).forEach((field) => {
      const identifier = article[field];
      const routeKey = normalizeArticleRouteSegment(identifier);
      const existing = identifiers.get(routeKey);

      if (
        existing &&
        (existing.articleIndex !== articleIndex || existing.identifier !== identifier)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['articles', articleIndex, field],
          message: `文章路由标识 "${identifier}" 与第 ${existing.articleIndex + 1} 篇文章的 ${existing.field} "${existing.identifier}" 冲突`,
        });
        return;
      }

      identifiers.set(routeKey, { articleIndex, field, identifier });
    });
  });
});

// Only expose card/detail fields. Keep paths, editorial flags and arbitrary YAML
// extensions in the source document, even when it is used by client components.
export const articleSummarySchema = articleMetadataSchema.omit({
  contentPath: true,
  draft: true,
  status: true,
}).strip().extend({
  category: categorySchema.strip().optional(),
  readingTime: z.number().default(0),
  imageSrcSet: z.string().optional(),
  imageWidth: z.number().optional(),
  imageHeight: z.number().optional(),
});

export const articleSchema = articleSummarySchema.extend({
  content: z.string().optional(),
  imageVariants: z.record(z.object({
    srcSet: z.string(), width: z.number(), height: z.number(),
  })).optional(),
});

export type HeaderSettings = z.infer<typeof headerSettingsSchema>;
export type AuthorSettings = z.infer<typeof authorSettingsSchema>;
export type FooterSettings = z.infer<typeof footerSettingsSchema>;
export type SiteBrandingSettings = z.infer<typeof siteBrandingSettingsSchema>;
export type SeasonSettings = z.infer<typeof seasonSettingsSchema>;
export type ThemeSettings = z.infer<typeof themeSettingsSchema>;
export type GeneralSettings = z.infer<typeof generalSettingsSchema>;
export type Category = z.infer<typeof categorySchema>;
export type PaginationSettings = z.infer<typeof paginationSettingsSchema>;
export type ArticleRoutesSettings = z.infer<typeof articleRoutesSettingsSchema>;
export type BackToTopSettings = z.infer<typeof backToTopSettingsSchema>;
export type SeoSettings = z.infer<typeof seoSettingsSchema>;
export type OgImageSettings = z.infer<typeof ogImageSettingsSchema>;
export type SitemapSettings = z.infer<typeof sitemapSettingsSchema>;
export type SiteSettings = z.infer<typeof siteSettingsSchema> & { tagAliases?: import('./taxonomy').TagAliases };
export type ArticleMetadata = z.infer<typeof articleMetadataSchema>;
export type SiteDocument = z.infer<typeof siteDocSchema>;
export type Article = z.infer<typeof articleSchema>;

// Friend Link types
export const friendLinkSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  avatar: imageSourceSchema,
  url: z.string().url(),
  tags: z.array(z.string()).default([]),
}).passthrough();

export const friendLinkSettingsSchema = z.object({
  description: z.string(),
  applyInfo: z.object({
    title: z.string(),
    description: z.string(),
    email: z.string().email(),
    agreement: z.string().optional(),
  }).passthrough(),
  links: z.array(friendLinkSchema),
}).passthrough();

// Config readers retain extension fields for round trips. Only the declared
// public shape is allowed across the server/client serialization boundary.
const publicNavigation: z.ZodType<NavigationItem> = z.lazy(() => z.object({
  id: z.string(), label: z.string(), href: z.string().optional(),
  items: z.array(publicNavigation).optional(),
}));
const publicLink = footerLinkSchema.strip();
const publicSeason = seasonSettingsSchema.strip().optional();
export const readerSettingsSchema = siteSettingsSchema.strip().extend({
  navigation: z.array(publicNavigation),
  header: headerSettingsSchema.strip(),
  author: authorSettingsSchema.strip(),
  footer: footerSettingsSchema.strip().extend({
    socialLinks: z.array(publicLink), legalLinks: z.array(publicLink),
    linkSections: z.array(footerSectionSchema.strip().extend({links:z.array(publicLink)})),
  }),
  branding: siteBrandingSettingsSchema.strip().optional(),
  theme: themeSettingsSchema.strip().extend({
    seasons:z.object({spring:publicSeason,summer:publicSeason,autumn:publicSeason,winter:publicSeason}).optional(),
  }),
  categories: z.array(categorySchema.strip()),
  pagination: paginationSettingsSchema.strip(),
  featured: siteSettingsSchema.shape.featured.unwrap().strip().optional(),
  articleRoutes: articleRoutesSettingsSchema.strip(),
  backToTop: backToTopSettingsSchema.strip().optional(),
  seo: seoSettingsSchema.strip().extend({rss:seoSettingsSchema.shape.rss.unwrap().strip().optional()}).optional(),
  ogImage: ogImageSettingsSchema.strip().optional(),
  sitemap: sitemapSettingsSchema.strip().optional(),
});
export const readerFriendsSchema = friendLinkSettingsSchema.strip().extend({
  applyInfo: friendLinkSettingsSchema.shape.applyInfo.strip(),
  links: z.array(friendLinkSchema.strip()),
});

export type FriendLink = z.infer<typeof friendLinkSchema>;
export type FriendLinkSettings = z.infer<typeof friendLinkSettingsSchema>;
