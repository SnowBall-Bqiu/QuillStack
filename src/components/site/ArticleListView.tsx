import { ReaderText } from './ReaderLanguage';
import type { ElementType, ReactNode } from 'react';
import { ArrowLeft, Tag } from 'lucide-react';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { dateLabel, type ReaderArticle } from '@/lib/reader';
import { tagPath } from '@/lib/taxonomy';
import type { SiteSettings } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardDescription, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import PixelBreadcrumb, { breadcrumbPresets } from './PixelBreadcrumb';
import PaginationControls, { listPageHref } from './PaginationControls';
import SiteHero from './SiteHero';

interface Props<T extends ReaderArticle> {
  settings: SiteSettings;
  articles: readonly T[];
  current: number;
  total: number;
  pageSize: number;
  category?: SiteSettings['categories'][number];
  tag?: string;
  relatedTags?: readonly string[];
  activity?: ReactNode;
  featured?: readonly ReaderArticle[];
  updated?: readonly ReaderArticle[];
  href?: (page: number) => string;
  linkComponent?: ElementType;
  pageLinkComponent?: ElementType;
  renderStats?: (article: T) => ReactNode;
}

export function ArticlesSkeleton() {
  return (
    <div className="space-y-8 max-w-4xl" role="status">
      <span className="sr-only"><ReaderText en="Loading posts">正在加载文章</ReaderText></span>
      {Array.from({ length: 3 }, (_, i) => (
        <Card key={i} className="overflow-hidden">
          <div className="flex flex-col md:flex-row">
            <Skeleton className="w-full md:w-48 h-48 md:h-auto" />
            <div className="flex-1 p-6 space-y-3">
              <Skeleton className="h-6 w-3/4" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
              <div className="flex items-center gap-2 pt-2">
                <Skeleton className="h-8 w-8 rounded-full" />
                <Skeleton className="h-4 w-24" />
              </div>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

// The data source supplies one already ordered page. Both deployments use
// the same markup, without pulling Next routing or static content into CMS.
export default function ArticleListView<T extends ReaderArticle>({
  settings, articles, total, current, pageSize, category, tag, relatedTags,
  activity, featured = [], updated = [], href, linkComponent: Link = 'a', pageLinkComponent, renderStats,
}: Props<T>) {
  const home = !category && tag === undefined;
  const firstHome = home && current === 1;
  const base = category ? '/category/' + encodeURIComponent(category.id)
    : tag !== undefined ? tagPath(tag, settings.tagAliases) : '';
  const list = articles.length > 0 ? (
    <PaginationControls articles={articles} author={settings.author} current={current}
      count={Math.ceil(total / pageSize)} href={href ?? (page => listPageHref(base, page))}
      showPin={home} tagLayout={tag !== undefined} renderStats={renderStats}
      linkComponent={Link} pageLinkComponent={pageLinkComponent} />
  ) : (
    <Card className="col-span-full text-center py-12 max-w-4xl">
      <CardHeader>
        <CardTitle className="font-headline"><ReaderText>暂无文章</ReaderText></CardTitle>
        <CardDescription><ReaderText en="Check back later for new posts.">{category ? '此分类下还没有文章哦OwO' : '请稍后再回来查看新内容！'}</ReaderText></CardDescription>
      </CardHeader>
    </Card>
  );

  if (tag !== undefined) {
    const related = [...new Set(relatedTags ?? articles.flatMap(a => a.tags ?? []))]
      .filter(name => name !== tag).slice(0, 10);
    return (
      <>
        <SiteHero settings={settings} title={'标签: ' + tag} description={'共 ' + total + ' 篇文章'} size="medium" />
        <div className="container mx-auto px-4 py-8">
          <PixelBreadcrumb items={[
            breadcrumbPresets.home,
            { label: '标签', href: '/tags' },
            { label: tag },
          ]} />
        </div>
        <div className="container mx-auto px-4 py-8">
          <div className="max-w-6xl mx-auto">
            <div className="mb-6">
              <Link href="/tags" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground transition-colors">
                <ArrowLeft className="h-4 w-4 mr-1" />
                <ReaderText>返回标签云</ReaderText>
              </Link>
            </div>
            {related.length > 0 && (
              <div className="mb-8">
                <h2 className="text-sm font-semibold text-muted-foreground mb-3"><ReaderText>相关标签</ReaderText></h2>
                <div className="flex flex-wrap gap-2">
                  {related.map(name => (
                    <Link key={name} href={tagPath(name, settings.tagAliases)} className="min-w-0 [overflow-wrap:anywhere]">
                      <Badge variant="outline" className="text-xs hover:bg-secondary/50 transition-colors">{name}</Badge>
                    </Link>
                  ))}
                </div>
              </div>
            )}
            {list}
            <div className="mt-12 pt-8 border-t">
              <div className="flex items-center justify-between">
                <Link href="/tags" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground transition-colors">
                  <Tag className="h-4 w-4 mr-2" />
                  <ReaderText>浏览所有标签</ReaderText>
                </Link>
                <span className="text-sm text-muted-foreground"><ReaderText>{'共 ' + total + ' 篇文章'}</ReaderText></span>
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <SiteHero settings={settings} headingAs={category ? 'p' : 'h1'} size={home ? 'large' : 'medium'} />
      {category && (
        <div className="container mx-auto px-5 -mt-8">
          <PixelBreadcrumb items={[
            breadcrumbPresets.home,
            breadcrumbPresets.category,
            { label: category.name, category: category.id },
          ]} />
        </div>
      )}
      <div className="container mx-auto px-5 py-12 md:py-16">
        {category && (
          <div className="max-w-4xl">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-4 h-4 shrink-0 rounded-full" style={{ backgroundColor: category.color || 'gray' }} />
              <h1 className="text-3xl md:text-4xl font-bold font-headline [overflow-wrap:anywhere]"><ReaderText category={category.id}>{category.name}</ReaderText></h1>
            </div>
            <Separator className="mb-8" />
          </div>
        )}
        <div className="qs-post-layout flex flex-col gap-8 xl:flex-row">
          <div className="min-w-0 flex-1 max-w-4xl">
            {firstHome && settings.featured?.enabled !== false && featured.length > 0 && (
              <section className="mb-10">
                <h2 className="mb-4 font-headline text-xl font-bold"><ReaderText>精选文章</ReaderText></h2>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {featured.map(a => (
                    <li key={a.slug}>
                      <Link className="block h-full rounded-xl border-l-4 border-primary bg-muted px-5 py-4 hover:underline [overflow-wrap:anywhere]"
                        href={buildCanonicalArticlePath(a.slug)}>{a.title}</Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {list}
          </div>
          {firstHome && (activity || updated.length > 0) && (
            <aside className="min-w-0 max-w-4xl space-y-8 empty:hidden xl:w-64">
              {activity}
              {updated.length > 0 && <section>
              <h2 className="mb-4 font-headline text-lg font-bold"><ReaderText>最近更新</ReaderText></h2>
              <ul className="divide-y">
                {updated.map(a => (
                  <li key={a.slug} className="py-3">
                    <Link href={buildCanonicalArticlePath(a.slug)} className="text-sm hover:underline [overflow-wrap:anywhere]">{a.title}</Link>
                    {a.updatedAt && <time dateTime={a.updatedAt} className="mt-1 block text-xs text-muted-foreground">{dateLabel(a.updatedAt)}</time>}
                  </li>
                ))}
              </ul>
              </section>}
            </aside>
          )}
        </div>
      </div>
    </>
  );
}
