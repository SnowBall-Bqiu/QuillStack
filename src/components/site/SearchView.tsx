'use client';

import { ReaderText, useReaderLanguage } from './ReaderLanguage';
import type { ElementType } from 'react';
import { FileX, Search } from 'lucide-react';
import ReaderLoading from './ReaderLoading';
import { canFuzzySearch, searchPageUrl, type ReaderArticle, type SearchMode } from '@/lib/reader';
import { tagPath } from '@/lib/taxonomy';
import type { SiteSettings } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { PageNavigation } from './PaginationControls';
import PixelBreadcrumb, { breadcrumbPresets } from './PixelBreadcrumb';
import PostCard from './PostCard';
import SiteHero from './SiteHero';

type Sort = 'date' | 'relevance';

interface SearchViewProps {
  settings: SiteSettings;
  query: string;
  articles?: readonly (ReaderArticle & { snippet?: string })[];
  total?: number;
  current?: number;
  pageSize?: number;
  sort?: Sort;
  mode?: SearchMode;
  approximate?: boolean;
  approximateFailed?: boolean;
  popularTags?: readonly string[];
  pending?: boolean;
  failed?: boolean;
  onRetry?: () => void;
  onSearch?: (url: string) => void;
  linkComponent?: ElementType;
}

export default function SearchView({
  settings, query, mode = 'auto', approximate, approximateFailed, articles = [], total = articles.length, sort = 'relevance',
  current = 1, pageSize, popularTags = [], pending, failed, onRetry, onSearch,
  linkComponent: Link = 'a',
}: SearchViewProps) {
  const { english } = useReaderLanguage();
  const title = query ? '搜索: ' + query : '搜索';
  const description = !query ? '输入关键词开始搜索'
    : pending ? '正在查找文章…' : failed ? '暂时无法加载搜索结果' : '找到 ' + total + ' 篇相关文章';

  return (
    <>
      <SiteHero settings={settings} title={title} description={description} size="medium" />
      <div className="container mx-auto px-4 py-8">
        <PixelBreadcrumb items={[breadcrumbPresets.home, { label: title }]} />
      </div>
      <div className="container mx-auto px-4 py-8">
        <div className="max-w-6xl mx-auto">
          <div className="mb-8 max-w-xl mx-auto">
            <form role="search" action="/search" method="get" className="relative"
              onSubmit={event => {
                const value = new FormData(event.currentTarget).get('q')?.toString().trim();
                if (!value || onSearch) event.preventDefault();
                if (value && onSearch) onSearch(searchPageUrl(value, sort, 1, mode));
              }}>
              <button type="submit" aria-label={english ? "Search" : "搜索"}
                className="absolute inset-y-0 left-0 flex w-12 items-center pl-4 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-ring">
                <Search className="h-5 w-5" />
              </button>
              <input key={query} name="q" type="search" required maxLength={200} defaultValue={query}
                aria-label={english ? "Search posts" : "搜索文章"} placeholder={english ? "Search titles, content or tags" : "搜索文章标题、内容、标签..."}
                className="w-full h-12 rounded-full border bg-card pl-12 pr-4 text-base shadow-sm transition-all focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2" />
              <input type="hidden" name="sort" value={sort} />
              {mode !== 'auto' && <input type="hidden" name="match" value={mode} />}
            </form>
            {approximateFailed && (
              <div role="status" className="mt-3 flex flex-wrap items-center justify-center gap-2 text-sm">
                <span>{english ? 'Similar spellings unavailable. Showing exact matches only.' : '近似匹配暂不可用，当前仅显示精确匹配。'}</span>
                {onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                  {english ? 'Retry similar spellings' : '重试近似匹配'}
                </Button>}
              </div>
            )}
            {canFuzzySearch(query) && !pending && !failed && <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 text-sm">
              {approximate && !approximateFailed && total > 0 && <span className="text-muted-foreground">
                {english ? 'Includes similar spellings' : '已包含近似匹配'}
              </span>}
              <Link className="py-2 underline underline-offset-4" href={searchPageUrl(query, sort, 1, approximate ? 'exact' : 'fuzzy')}>
                {approximate ? (english ? 'Exact matches only' : '只看精确匹配') : (english ? 'Include similar spellings' : '尝试模糊搜索')}
              </Link>
            </div>}
          </div>

          <div aria-live="polite" aria-atomic="true" className="sr-only"><ReaderText>{description}</ReaderText></div>
          {!query ? (
            <div className="text-center py-16">
              <div className="bg-card border rounded-xl p-8 sm:p-12 max-w-md mx-auto">
                <Search className="h-16 w-16 mx-auto text-muted-foreground mb-4" />
                <h2 className="text-2xl font-bold font-headline mb-2"><ReaderText>开始搜索</ReaderText></h2>
                <p className="text-muted-foreground"><ReaderText>在上方输入框输入关键词，搜索文章标题、内容或标签</ReaderText></p>
              </div>
            </div>
          ) : pending ? (
            <ReaderLoading label="正在查找文章…" en="Searching…" />
          ) : failed ? (
            <div className="space-y-4 text-center py-16">
              <p role="alert"><ReaderText>暂时无法加载搜索索引。</ReaderText></p>
              {onRetry && <Button onClick={onRetry}><ReaderText>重试</ReaderText></Button>}
            </div>
          ) : total > 0 ? (
            <>
              {total > 1 && <nav aria-label={english ? "Sort search results" : "搜索排序"} className="mb-6 flex justify-end gap-4 text-sm">
                {(['relevance', 'date'] as const).map(order => (
                  <Link key={order} href={searchPageUrl(query, order, 1, mode)}
                    aria-current={sort === order ? 'true' : undefined}
                    className={sort === order
                      ? 'font-bold underline decoration-primary decoration-2 underline-offset-4'
                      : 'text-muted-foreground hover:text-foreground transition-colors'}>
                    <ReaderText>{order === 'date' ? '发布时间' : '相关性'}</ReaderText>
                  </Link>
                ))}
              </nav>}
              <div className="space-y-6">
                {articles.map(article => (
                  <PostCard key={article.slug} article={article} excerpt={article.snippet}
                    highlightQuery={query} author={settings.author} showAuthorAvatar={false}
                    linkComponent={Link} />
                ))}
              </div>
              {pageSize && pageSize > 0 ? (
                <PageNavigation current={current} count={Math.ceil(total / pageSize)} href={n => searchPageUrl(query, sort, n, mode)}
                  linkComponent={Link} />
              ) : null}
            </>
          ) : (
            <>
              <div className="text-center py-16">
                <div className="bg-card border rounded-xl p-8 sm:p-12 max-w-md mx-auto">
                  <FileX className="h-16 w-16 mx-auto text-muted-foreground mb-4" />
                  <h2 className="text-2xl font-bold font-headline mb-2"><ReaderText>未找到结果</ReaderText></h2>
                  <p className="text-muted-foreground mb-4 [overflow-wrap:anywhere]">
                    {english ? "No posts matched " : "没有找到与 "}&quot;<span className="font-semibold text-foreground">{query}</span>&quot;{!english && " 相关的文章"}
                  </p>
                  <div className="text-sm text-muted-foreground">
                    <ReaderText>搜索建议</ReaderText>
                    <ul className="mt-2 space-y-1">
                      <li><ReaderText>• 检查关键词拼写</ReaderText></li>
                      <li><ReaderText>• 尝试使用更简单的关键词</ReaderText></li>
                      <li><ReaderText>• 尝试搜索</ReaderText><Link href="/tags" className="hover:underline"><ReaderText>标签</ReaderText></Link></li>
                    </ul>
                  </div>
                </div>
              </div>
              {popularTags.length > 0 && (
                <div className="mt-12 text-center">
                  <h3 className="text-sm font-semibold text-muted-foreground mb-4"><ReaderText>或者浏览这些标签</ReaderText></h3>
                  <div className="flex flex-wrap justify-center gap-2">
                    {popularTags.slice(0, 8).map(tag => (
                      <Link key={tag} href={tagPath(tag, settings.tagAliases)}
                        className="inline-flex max-w-full items-center rounded-full border px-3 py-1 text-sm hover:bg-secondary transition-colors [overflow-wrap:anywhere]">
                        {tag}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
