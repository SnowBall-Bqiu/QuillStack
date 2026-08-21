import { z } from 'zod';
import {
  isPortableArticleRouteSegment,
  normalizeArticleRouteSegment,
} from './article-paths';
import { resolveArticleContentPath } from './article-content';

const absoluteUrlSchema = z.string().url();

export const imageSourceSchema = z.string().refine(
  (value) =>
    /^\/(?!\/)/.test(value) ||
    (/^https?:\/\//i.test(value) && absoluteUrlSchema.safeParse(value).success),
  { message: 'Expected a valid HTTP(S) URL or root-relative path' }
);

const isoDateTimeSchema = z.string().datetime({ offset: true });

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

const socialLinkSchema = z.object({
  id: z.string(),
  label: z.string(),
  href: z.string(),
}).passthrough();

const footerLinkSchema = z.object({
  id: z.string(),
  label: z.string(),
  href: z.string(),
}).passthrough();

const footerSectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  links: z.array(footerLinkSchema),
}).passthrough();

export const footerSettingsSchema = z.object({
  text: z.string(),
  brandName: z.string(),
  brandDescription: z.string(),
  logoIcon: z.string().optional().default('Code'),
  madeIn: z.string(),
  socialLinks: z.array(socialLinkSchema),
  linkSections: z.array(footerSectionSchema),
  legalLinks: z.array(footerLinkSchema),
}).passthrough();


export const themeSettingsSchema = z.object({
  bodyFont: z.string(),
  headlineFont: z.string(),
}).passthrough();

export const generalSettingsSchema = z.object({
  siteTitle: z.string(),
  siteDescription: z.string(),
}).passthrough();

export const categorySchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
}).passthrough();

export const paginationSettingsSchema = z.object({
  postsPerPage: z.number().positive(),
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
  siteUrl: z.string().url(),
  ogImageGenerationLimit: z.number().int().nonnegative().default(10),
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

export const siteSettingsSchema = generalSettingsSchema.extend({
  navigation: z.array(navigationItemSchema),
  header: headerSettingsSchema,
  author: authorSettingsSchema,
  footer: footerSettingsSchema,
  theme: themeSettingsSchema,
  categories: z.array(categorySchema),
  pagination: paginationSettingsSchema,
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
  title: z.string(),
  contentPath: articleContentPathSchema,
  publishedAt: isoDateTimeSchema,
  excerpt: z.string(),
  imageUrl: imageSourceSchema.optional(),
  imageHint: z.string().optional(),
  categoryId: z.string().optional(),
  updatedAt: isoDateTimeSchema.optional(),
  tags: z.array(z.string()).default([]),
}).passthrough();

export const siteDocSchema = z.object({
  articles: z.array(articleMetadataSchema),
}).passthrough().superRefine((siteDoc, context) => {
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

export const articleSchema = articleMetadataSchema.extend({
  content: z.string().optional(),
  category: categorySchema.optional(), // Will be populated by getArticles
  readingTime: z.number().default(0),
}).passthrough();

export type HeaderSettings = z.infer<typeof headerSettingsSchema>;
export type AuthorSettings = z.infer<typeof authorSettingsSchema>;
export type FooterSettings = z.infer<typeof footerSettingsSchema>;
export type ThemeSettings = z.infer<typeof themeSettingsSchema>;
export type GeneralSettings = z.infer<typeof generalSettingsSchema>;
export type Category = z.infer<typeof categorySchema>;
export type PaginationSettings = z.infer<typeof paginationSettingsSchema>;
export type ArticleRoutesSettings = z.infer<typeof articleRoutesSettingsSchema>;
export type BackToTopSettings = z.infer<typeof backToTopSettingsSchema>;
export type SeoSettings = z.infer<typeof seoSettingsSchema>;
export type OgImageSettings = z.infer<typeof ogImageSettingsSchema>;
export type SitemapSettings = z.infer<typeof sitemapSettingsSchema>;
export type SiteSettings = z.infer<typeof siteSettingsSchema>;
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

export type FriendLink = z.infer<typeof friendLinkSchema>;
export type FriendLinkSettings = z.infer<typeof friendLinkSettingsSchema>;
