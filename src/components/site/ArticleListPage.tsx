import { categoryLabel, readerIdentity } from '@/lib/reader-locale';
import { tagLabel, tagPath, tagSegment } from '@/lib/taxonomy';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { HomeActivity } from './Activity';
import { getArticles, getSiteSettings, readActivitySnapshot } from '@/lib/data';
import { EMPTY_ARTICLE_ROUTE_SEGMENT as EMPTY } from '@/lib/article-routes';
import { staticRouteValue } from '@/lib/article-paths';
import { getOgImageUrl, pageAlternates, truncateDescription } from '@/lib/seo';
import { homeOrder, recentUpdates, tagCounts } from '@/lib/reader';
import { BreadcrumbSchema, WebsiteSchema } from '@/components/seo';
import ArticleListView from './ArticleListView';
import LegacyPageLink, { StaticPageLink } from './LegacyPageLink';

type ListParams = { slug?: string; tag?: string; page?: string };
type ListKind = 'home' | 'category' | 'tags';

export async function listParams(kind: ListKind, paginated = false) {
  const [settings, articles] = await Promise.all([getSiteSettings(), getArticles()]);
  const groups: { params: ListParams; count: number }[] = kind === 'home'
    ? [{ params: {}, count: articles.length }]
    : kind === 'category'
      ? settings.categories.map(c => ({
          params: { slug: c.id }, count: articles.filter(a => a.categoryId === c.id).length,
        }))
      : tagCounts(articles).map(([tag, count]) => ({ params: { tag: tagSegment(tag, settings.tagAliases) }, count }));
  const pages = groups.flatMap(({ params, count }) => {
    if (!paginated) return [params];
    return Array.from({ length: Math.ceil(count / settings.pagination.postsPerPage) - 1 }, (_, i) => ({
      ...params, page: String(i + 2),
    }));
  });
  // An empty generateStaticParams array breaks static export in Next 15.
  // The build's cleanup step removes these placeholders.
  if (pages.length) return pages;
  return [{ ...(kind === 'category' ? { slug: EMPTY } : kind === 'tags' ? { tag: EMPTY } : {}),
    ...(paginated ? { page: EMPTY } : {}) }];
}

async function listing({ slug, tag, page }: ListParams) {
  if (slug !== undefined) slug=staticRouteValue(slug);
  const [settings, articles] = await Promise.all([getSiteSettings(), getArticles()]);
  if (tag !== undefined) tag=tagLabel(staticRouteValue(tag), settings.tagAliases);
  const category = settings.categories.find(c => c.id === slug);
  const home = slug === undefined && tag === undefined;
  const current = page === undefined ? 1 : Number(page);
  const filtered = home ? homeOrder(articles)
    : articles.filter(a => tag !== undefined ? a.tags.includes(tag) : a.categoryId === slug);
  if ((slug !== undefined && !category) || (tag !== undefined && !filtered.length) ||
      (page !== undefined && (page !== String(current) || !Number.isSafeInteger(current) || current < 2 ||
        current > Math.ceil(filtered.length / settings.pagination.postsPerPage)))) notFound();
  const base = home ? '' : tag !== undefined ? tagPath(tag, settings.tagAliases)
    : '/category/' + encodeURIComponent(slug!);
  const title = home ? settings.siteTitle : category?.name ?? '标签 · ' + tag;
  const path = current > 1 ? base + '/page/' + current : base || '/';
  return { settings, articles, filtered, base, current, category, title, home, path, tag };
}

export async function listMetadata(params: ListParams): Promise<Metadata> {
  const { settings, filtered, category, home, path, title, current } = await listing(params);
  const identity = readerIdentity(settings);
  const en = identity.language === 'en';
  const localized = home ? identity.title : en ? (category
    ? categoryLabel(settings.i18n, category.id, title)
    : title.replace(/^标签 · /, 'Tag · ')) : title;
  const label = localized + (current > 1 ? (en ? ' · Page ' + current : ' · 第 ' + current + ' 页') : '');
  const description = home ? truncateDescription(identity.description)
    : localized + (en ? ' · ' + filtered.length + ' posts' : '，共 ' + filtered.length + ' 篇文章');
  const alternates = pageAlternates(settings, path);
  const image = category
    ? getOgImageUrl('category', category.id, settings, settings.categories.indexOf(category))
    : getOgImageUrl('home', '', settings);
  return {
    title: home ? { absolute: label } : label,
    description,
    keywords: [...settings.seo?.keywords ?? [], ...(home ? [] : [localized])],
    alternates,
    openGraph: { title: label, description, url: alternates.canonical, type: 'website', images: [image] },
    twitter: { card: 'summary_large_image', title: label, description, images: [image.url], creator: settings.seo?.twitterHandle },
  };
}

export default async function ArticleListPage({ params }: { params: ListParams }) {
  const { settings, articles, filtered, category, base, home, current, path, tag } = await listing(params);
  const en = readerIdentity(settings).language === 'en';
  const breadcrumbs = [
    { name: en ? 'Home' : '首页', path: '/' },
    ...(!home ? [
      category ? { name: en ? 'Categories' : '分类', path: '/category' } : { name: en ? 'Tags' : '标签', path: '/tags' },
      { name: category ? categoryLabel(settings.i18n, category.id, category.name) : tag!, path: base },
    ] : []),
    ...(current > 1 ? [{ name: en ? 'Page ' + current : '第 ' + current + ' 页', path }] : []),
  ];
  const firstHome = home && current === 1;
  const featured = firstHome && settings.featured?.enabled !== false ? articles.filter(a => a.featured) : [];
  const updated = firstHome ? recentUpdates(articles) : [];
  const relatedTags = tag ? [...new Set(filtered.flatMap(article => article.tags))] : undefined;
  const size = settings.pagination.postsPerPage;
  const integration = settings.readerServices;
  const community = integration?.communityUrl?.replace(/\/$/, '');
  const showActivity = firstHome && integration?.activity !== false;
  const snapshot = showActivity && integration?.activity && !community ? await readActivitySnapshot(articles) : undefined;
  return (
    <>
      {firstHome ? <WebsiteSchema settings={settings} /> : <BreadcrumbSchema settings={settings} items={breadcrumbs} />}
      <Suspense fallback={null}>
        <LegacyPageLink base={base} count={Math.ceil(filtered.length / size)} />
      </Suspense>
      <ArticleListView settings={settings} articles={filtered.slice((current - 1) * size, current * size)}
          total={filtered.length} current={current} pageSize={size} category={category} tag={tag}
          activity={showActivity && (community || snapshot)
            ? <HomeActivity endpoint={community ? community + '/api/community/activity' : undefined} snapshot={snapshot} /> : undefined}
          relatedTags={relatedTags} featured={featured} updated={updated}
          linkComponent={Link} pageLinkComponent={StaticPageLink} />
    </>
  );
}
