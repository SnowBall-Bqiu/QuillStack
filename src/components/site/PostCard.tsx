import { CoverImage } from './CoverImage';
import { categoryBadgeStyle } from '@/lib/reader-appearance';
import { ReaderText, TagLink } from './ReaderLanguage';
import type { ElementType, ReactNode } from 'react';
import { dateLabel, type ReaderArticle, type ReaderAuthor } from '@/lib/reader';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Clock, Pin, Tag } from 'lucide-react';

type PostCardProps = {
  article: ReaderArticle;
  author?: ReaderAuthor | null;
  showPin?: boolean;
  linkComponent?: ElementType;
  stats?: ReactNode;
  excerpt?: string;
  highlightQuery?: string;
  showAuthorAvatar?: boolean;
};

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightedText({ text, query }: { text: string; query?: string }) {
  const trimmedQuery = query?.trim();

  if (!trimmedQuery) {
    return <>{text}</>;
  }

  const parts = text.split(new RegExp(`(${escapeRegExp(trimmedQuery)})`, 'gi'));

  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === trimmedQuery.toLowerCase() ? (
          <mark key={`${part}-${index}`} className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-500/40">
            {part}
          </mark>
        ) : (
          <span key={`${part}-${index}`}>{part}</span>
        )
      )}
    </>
  );
}

export default function PostCard({
  article, author, excerpt, highlightQuery, showAuthorAvatar = true, showPin = false,
  linkComponent: Link = 'a', stats,
}: PostCardProps) {
  const href = buildCanonicalArticlePath(article.slug);
  const tags = [...new Set(article.tags)];
  const summary = excerpt ?? article.excerpt ?? '';
  const categoryStyle = categoryBadgeStyle(article.category?.color);

  return (
    <Card data-article-slug={article.slug} className="group hover:shadow-lg transition-all duration-300 overflow-hidden motion-safe:hover:scale-[1.02] motion-safe:active:scale-[1.01] active:shadow-md motion-reduce:transition-none">
      <div className="qs-card-row flex flex-col md:flex-row">
        {article.imageUrl && (
          <div className="qs-card-picture w-full md:w-1/3 shrink-0 overflow-hidden md:self-stretch">
            <Link href={href} tabIndex={-1} aria-hidden="true" className="block h-full">
              <picture className="block relative w-full aspect-[4/3] md:aspect-auto md:h-full">
                {article.imageSrcSet && (
                  <source type="image/webp" srcSet={article.imageSrcSet} sizes="(max-width: 768px) 100vw, 33vw" />
                )}
                <CoverImage src={article.imageUrl} alt={article.imageHint || article.title}
                  hint={article.imageHint} sizes="(max-width: 768px) 100vw, 33vw"
                  width={article.imageWidth} height={article.imageHeight}
                  className="absolute inset-0 h-full w-full object-cover motion-safe:group-hover:scale-105 transition-transform duration-500 motion-reduce:transition-none" />
              </picture>
            </Link>
          </div>
        )}
        <div className="qs-card-text min-w-0 flex-grow flex flex-col p-6 md:p-8 [overflow-wrap:anywhere]">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {showPin && article.pinned && <Badge><Pin className="mr-1 h-3 w-3" /><ReaderText>置顶</ReaderText></Badge>}
            {article.category ? (
              <Link href={'/category/' + encodeURIComponent(article.category.id)} className="w-fit max-w-full z-10">
                <Badge style={categoryStyle} className="border-transparent">
                  <ReaderText category={article.category.id}>{article.category.name}</ReaderText>
                </Badge>
              </Link>
            ) : <Badge variant="secondary" className="w-fit"><ReaderText>未分类</ReaderText></Badge>}
          </div>
          <h2 className="text-2xl font-bold font-headline mb-2">
            <Link href={href} className="hover:text-primary transition-colors">
              <HighlightedText text={article.title} query={highlightQuery} />
            </Link>
          </h2>
          <p className="text-muted-foreground text-base flex-grow mb-4">
            <HighlightedText text={summary} query={highlightQuery} />
          </p>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-3">
              {tags.slice(0, highlightQuery ? tags.length : 3).map(tag => (
                <TagLink key={tag} name={tag} linkComponent={Link} className="min-w-0 max-w-full">
                  <Badge variant="outline" className="text-xs hover:bg-secondary/50 transition-colors">
                    <Tag className="h-3 w-3 mr-1 shrink-0" />
                    <HighlightedText text={tag} query={highlightQuery} />
                  </Badge>
                </TagLink>
              ))}
              {!highlightQuery && tags.length > 3 && (
                <Badge variant="outline" className="text-xs">+{tags.length - 3}</Badge>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground mt-auto">
            {author && showAuthorAvatar && author.avatarUrl && (
              <img src={author.avatarUrl} alt={author.avatarHint || ''} width={24} height={24}
                loading="lazy" decoding="async" className="size-6 rounded-full object-cover" />
            )}
            {author && <span className="font-medium"><ReaderText field="author">{author.name}</ReaderText></span>}
            {stats}
            {!!article.readingTime && article.readingTime > 0 && (
              <>
                {author && <span aria-hidden="true" className="hidden md:block">&bull;</span>}
                <div className="hidden md:flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  <span>{article.readingTime} <ReaderText>分钟</ReaderText></span>
                </div>
              </>
            )}
            {(author || !!article.readingTime) && <span aria-hidden="true" className="hidden md:block">&bull;</span>}
            <time dateTime={article.publishedAt} className="hidden md:block">{dateLabel(article.publishedAt)}</time>
          </div>
        </div>
      </div>
    </Card>
  );
}
