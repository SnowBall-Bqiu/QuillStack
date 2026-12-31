import { readerDate, type readerIdentity } from '@/lib/reader-locale';
import { categoryBadgeStyle } from '@/lib/reader-appearance';
import { ReaderNavigation, ReaderText, TagLink, TranslationLink } from './ReaderLanguage';
import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Calendar, Clock, Tag, User } from 'lucide-react';
import { type ReaderArticle, type ReaderAuthor, type ArticleLink } from '@/lib/reader';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { renderMarkdown } from '@/lib/render-markdown';
import { Badge } from '@/components/ui/badge';
import { ReadingOptions } from './ReadingPreferences';
import { MarkdownBody } from './MarkdownBody';
import { ReadingProgress, ShareArticle } from './ReadingTools';
import ClientContents from './ClientContents';
import ArticleImageLightbox from './ArticleImageLightbox';

type ReaderProps = {
  article: ReaderArticle;
  author?: ReaderAuthor | null;
  identity?: ReturnType<typeof readerIdentity>;
  canonicalUrl: string;
  shareUrl?: string;
  previous?: ArticleLink;
  next?: ArticleLink;
  related?: ArticleLink[];
  seriesLinks?: ArticleLink[];
  sanitize?: (html: string) => string;
  children?: ReactNode;
  metrics?: ReactNode;
};

// Preserve the calendar day written by the author, including ISO time offsets.
function displayDate(iso: string) {
  return <ReaderText en={readerDate(iso, 'en')}>{readerDate(iso, 'zh-CN')}</ReaderText>;
}

function ArticleDetails({ article, author, metrics }: Pick<ReaderProps, 'article' | 'author' | 'metrics'>) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4 text-muted-foreground">
      <div className="flex min-w-0 items-center space-x-4 text-sm">
        {author?.avatarUrl && (
          <img
            src={author.avatarUrl}
            alt={author.avatarHint || author.name}
            width={40}
            height={40}
            className="h-10 w-10 shrink-0 rounded-full object-cover"
          />
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          {author && (
            <div className="flex min-w-0 items-center space-x-2">
              <User className="h-4 w-4 shrink-0" />
              <span className="[overflow-wrap:anywhere]"><ReaderText field="author">{author.name}</ReaderText></span>
            </div>
          )}
          <div className="flex items-center space-x-2">
            <Calendar className="h-4 w-4" />
            <time dateTime={article.publishedAt}>{displayDate(article.publishedAt)}</time>
          </div>
          {(article.readingTime ?? 0) > 0 && (
            <div className="flex items-center space-x-2">
              <Clock className="h-4 w-4" />
              <span>{article.readingTime} <ReaderText>分钟阅读</ReaderText></span>
            </div>
          )}
          {metrics}
          <ReadingOptions />
        </div>
      </div>
      {article.category && (
        <a href={'/category/' + encodeURIComponent(article.category.id)} className="min-w-0">
          <Badge
            style={categoryBadgeStyle(article.category.color)}
            className="mb-4 rounded-full border-transparent px-3 py-1 text-sm font-normal [overflow-wrap:anywhere]"
          >
            <span className="mr-2 h-2 w-2 shrink-0 rounded-full bg-current" />
            <ReaderText category={article.category.id}>{article.category.name}</ReaderText>
          </Badge>
        </a>
      )}
    </div>
  );
}

function TagLinks({ tags }: { tags: string[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {tags.map(tag => (
        <TagLink key={tag} name={tag} className="min-w-0">
          <Badge
            variant="secondary"
            className="cursor-pointer text-xs transition-colors [overflow-wrap:anywhere] hover:bg-secondary/80"
          >
            {tag}
          </Badge>
        </TagLink>
      ))}
    </div>
  );
}

function SeriesContents({ article, seriesLinks = [] }: Pick<ReaderProps, 'article' | 'seriesLinks'>) {
  if (!article.series || seriesLinks.length < 2) return null;
  const position = seriesLinks.findIndex(link => link.slug === article.slug);
  if (position < 0) return null;
  return (
    <ReaderNavigation label="系列文章" englishLabel="Post series" className="mb-6 rounded-lg border bg-muted/30 px-4 text-sm print:hidden">
      <details open={seriesLinks.length <= 5}>
        <summary className="cursor-pointer py-3 font-semibold [overflow-wrap:anywhere]">
          {article.series}
          <span className="ml-2 whitespace-nowrap font-normal tabular-nums text-muted-foreground">
            <ReaderText en={`Part ${position + 1} of ${seriesLinks.length}`}>{`第 ${position + 1} / ${seriesLinks.length} 篇`}</ReaderText>
          </span>
        </summary>
        <ol className="mb-3 max-h-64 list-decimal overflow-auto border-t pl-7 pt-2 marker:text-muted-foreground">
          {seriesLinks.map(({ slug, title }, index) => (
            <li key={slug} className="py-1.5 pl-1 [overflow-wrap:anywhere]">
              {index === position
                ? <span aria-current="page" className="font-semibold">{title}</span>
                : <a href={buildCanonicalArticlePath(slug)} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">{title}</a>}
            </li>
          ))}
        </ol>
      </details>
    </ReaderNavigation>
  );
}

function ReadingLinks({ previous, next, related = [] }: Pick<ReaderProps, 'previous' | 'next' | 'related'>) {
  return (
    <>
      {(previous || next) && (
        <ReaderNavigation label="相邻文章" englishLabel="Adjacent posts" className="grid gap-4 sm:grid-cols-2">
          {previous && (
            <a rel="prev" href={buildCanonicalArticlePath(previous.slug)}
              className="group min-w-0 rounded-xl border bg-card p-5 shadow-sm transition-shadow [overflow-wrap:anywhere] hover:shadow-lg">
              <span className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
                <ArrowLeft className="h-4 w-4 motion-safe:transition-transform motion-safe:group-hover:-translate-x-1" />
                <ReaderText>上一篇</ReaderText>
              </span>
              {previous.title}
            </a>
          )}
          {next && (
            <a rel="next" href={buildCanonicalArticlePath(next.slug)}
              className="group min-w-0 rounded-xl border bg-card p-5 text-right shadow-sm transition-shadow [overflow-wrap:anywhere] hover:shadow-lg sm:col-start-2">
              <span className="mb-2 flex items-center justify-end gap-2 text-sm text-muted-foreground">
                <ReaderText>下一篇</ReaderText>
                <ArrowRight className="h-4 w-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
              </span>
              {next.title}
            </a>
          )}
        </ReaderNavigation>
      )}
      {related.length > 0 && (
        <section className="rounded-xl border bg-card p-6 shadow-sm">
          <h2 className="mb-2 font-headline text-lg font-semibold"><ReaderText>相关文章</ReaderText></h2>
          <ul className="divide-y">
            {related.map(item => (
              <li key={item.slug}>
                <a className="block py-3 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                  href={buildCanonicalArticlePath(item.slug)}>
                  {item.title}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function ArticleReader({
  article, author, identity, canonicalUrl, shareUrl, previous, next, related, seriesLinks, sanitize, children, metrics,
}: ReaderProps) {
  const { html, headings } = renderMarkdown(article.content || '', article.imageVariants);
  const tags = Array.from(new Set(article.tags));
  const updated = article.updatedAt && Date.parse(article.updatedAt) > Date.parse(article.publishedAt);
  const bodyId = 'reader-body-' + article.slug;

  return (
    <div data-page-template={article.pageTemplate ?? 'article'} className="container mx-auto px-4 pt-4 md:pt-8">
      <ReadingProgress target={bodyId} />
      {headings.length>0 && <noscript>
        <ReaderNavigation className="mb-6 rounded-lg border p-4 print:hidden" label="文章目录" englishLabel="Table of contents">
          <h2 className="font-semibold"><ReaderText>目录</ReaderText></h2>
          {headings.map(heading => <a key={heading.id} className="block py-1 underline"
            href={'#' + encodeURIComponent(heading.id)}>{heading.text}</a>)}
        </ReaderNavigation>
      </noscript>}
      <div className="qs-reading-grid mx-auto flex max-w-6xl gap-8">
        <div className="min-w-0 flex-1 space-y-6">
          <div className="qs-content-panel overflow-hidden rounded-xl border bg-card shadow-lg">
            <div className="p-6 md:p-10">
              <ArticleDetails article={article} author={author} metrics={metrics} />
              {canonicalUrl.includes("/posts/") && <TranslationLink slug={article.slug}/>}
              <SeriesContents article={article} seriesLinks={seriesLinks} />
              <article id={bodyId} lang={identity?.language} data-print-article="" data-article-id={article.id} className="prose max-w-none dark:prose-invert">
                <header className="hidden print:block">
                  <h1>{article.title}</h1>
                  <p>{identity?.author || author?.name} · {displayDate(article.publishedAt)}</p>
                  <p>{canonicalUrl}</p>
                </header>
                <ArticleImageLightbox key={article.slug}>
                  <MarkdownBody html={sanitize ? sanitize(html) : html} canonicalUrl={canonicalUrl} />
                </ArticleImageLightbox>
              </article>
              <footer className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t pt-6">
                {tags.length > 0 && <div className="w-full lg:hidden"><TagLinks tags={tags} /></div>}
                {updated && article.updatedAt && (
                  <time dateTime={article.updatedAt} className="text-sm text-muted-foreground">
                    <ReaderText>更新于</ReaderText> {displayDate(article.updatedAt)}
                  </time>
                )}
                <div className="ml-auto"><ShareArticle title={article.title} url={shareUrl || canonicalUrl}
                  book={{target:bodyId,canonicalUrl,language:identity?.language,author:identity?.author || author?.name,publishedAt:article.publishedAt}} /></div>
              </footer>
            </div>
          </div>
          <ReadingLinks previous={previous} next={next} related={related} />
          {children}
        </div>
        <ClientContents target={bodyId}>
          {tags.length ? <div className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
              <Tag className="h-4 w-4" />
              <ReaderText>标签</ReaderText>
            </h3>
            <TagLinks tags={tags} />
          </div> : null}
        </ClientContents>
      </div>
    </div>
  );
}
