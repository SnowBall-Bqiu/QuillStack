import type { ElementType, ReactNode } from 'react';
import type { ReaderArticle, ReaderAuthor } from '@/lib/reader';
import PageLinks from './PageLinks';
import PostCard from './PostCard';

interface NavigationProps {
  current: number;
  count: number;
  href: (page: number) => string;
  linkComponent?: ElementType;
}

// The exported pages and the API both use a clean first URL and real links
// for every subsequent page. The old ?page= form is only an incoming alias.
export function listPageHref(base: string, page: number) {
  const prefix = base === '/' ? '' : base;
  return page === 1 ? prefix || '/' : prefix + '/page/' + page;
}

function pageNumbers(current: number, count: number) {
  if (count <= 5) return Array.from({ length: count }, (_, i) => i + 1);
  const pages: (number | '…')[] = [1];
  if (current > 3) pages.push('…');
  const start = current > count - 2 ? count - 2 : Math.max(2, current - 1);
  const end = current <= 2 ? 3 : Math.min(current + 1, count - 1);
  for (let i = start; i <= end; i++) pages.push(i);
  if (current < count - 2) pages.push('…');
  pages.push(count);
  return pages;
}

export function PageNavigation({ current, count, href, linkComponent }: NavigationProps) {
  if (count <= 1) return null;
  // Resolve the href callback on the server. Only the bounded set of visible
  // links crosses into the language-aware client component.
  const pages = pageNumbers(current, count).map(page => ({ page, url: page === '…' ? undefined : href(page) }));
  return <PageLinks current={current} pages={pages} linkComponent={linkComponent}
    previous={current > 1 ? href(current - 1) : undefined}
    next={current < count ? href(current + 1) : undefined}/>;
}

interface Props<T extends ReaderArticle> extends NavigationProps {
  articles: readonly T[];
  author: ReaderAuthor;
  showPin?: boolean;
  tagLayout?: boolean;
  renderStats?: (article: T) => ReactNode;
  pageLinkComponent?: ElementType;
}

export default function PaginationControls<T extends ReaderArticle>({
  articles, author, showPin, tagLayout, renderStats, linkComponent, pageLinkComponent, ...navigation
}: Props<T>) {
  return (
    <div>
      <div className={tagLayout ? 'space-y-6' : 'space-y-8 max-w-4xl'} data-article-list>
        {articles.map(article => (
          <PostCard key={article.slug} article={article} author={author} showPin={showPin}
            linkComponent={linkComponent} stats={renderStats?.(article)} />
        ))}
      </div>
      <PageNavigation {...navigation} linkComponent={pageLinkComponent ?? linkComponent} />
    </div>
  );
}
