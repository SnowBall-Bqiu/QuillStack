'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import type { Article, SiteSettings } from '@/lib/types';
import SiteHero from '@/components/site/SiteHero';
import PostCard from '@/components/site/PostCard';
import PixelBreadcrumb, { breadcrumbPresets } from '@/components/site/PixelBreadcrumb';
import { BreadcrumbSchema, createHomeBreadcrumb } from '@/components/seo';
import { Search, FileX } from 'lucide-react';

interface SearchPageClientProps {
  articles: Article[];
  settings: SiteSettings;
}

type SearchResult = {
  article: Article;
  excerpt: string;
};

function toPlainText(value: string) {
  return value
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[#>*_~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createSearchExcerpt(article: Article, query: string) {
  const lowerQuery = query.toLowerCase();
  const excerpt = toPlainText(article.excerpt);

  if (excerpt.toLowerCase().includes(lowerQuery)) {
    return article.excerpt;
  }

  const content = toPlainText(article.content ?? '');
  const matchIndex = content.toLowerCase().indexOf(lowerQuery);

  if (matchIndex === -1) {
    return article.excerpt;
  }

  const contextLength = 72;
  const start = Math.max(matchIndex - contextLength, 0);
  const end = Math.min(matchIndex + query.length + contextLength, content.length);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < content.length ? '...' : '';

  return `${prefix}${content.slice(start, end)}${suffix}`;
}

export default function SearchPageClient({ articles, settings }: SearchPageClientProps) {
  const searchParams = useSearchParams();
  const query = searchParams.get('q')?.trim() || '';

  const results = useMemo(() => {
    if (!query) return [];
    const lowerQuery = query.toLowerCase();
    return articles.reduce<SearchResult[]>((matchedArticles, article) => {
      const inTitle = article.title.toLowerCase().includes(lowerQuery);
      const inExcerpt = article.excerpt.toLowerCase().includes(lowerQuery);
      const inContent = toPlainText(article.content ?? '').toLowerCase().includes(lowerQuery);
      const inTags = article.tags?.some((tag) => tag.toLowerCase().includes(lowerQuery)) ?? false;

      if (inTitle || inExcerpt || inContent || inTags) {
        matchedArticles.push({
          article,
          excerpt: createSearchExcerpt(article, query),
        });
      }

      return matchedArticles;
    }, []);
  }, [articles, query]);

  const breadcrumbItems = [
    createHomeBreadcrumb(settings),
    { name: '搜索', path: '/search' },
  ];

  return (
    <>
      <BreadcrumbSchema settings={settings} items={breadcrumbItems} />
      <SiteHero
        settings={settings}
        title={query ? `搜索: ${query}` : '搜索'}
        description={
          query
            ? `找到 ${results.length} 篇相关文章`
            : '输入关键词开始搜索'
        }
        size="medium"
      />
      <div className="container mx-auto px-4 py-8">
        <PixelBreadcrumb
          items={[
            breadcrumbPresets.home,
            { label: query ? `搜索: ${query}` : '搜索' },
          ]}
        />
      </div>
      <div className="container mx-auto px-4 py-8">
        <div className="max-w-6xl mx-auto">
          {/* 搜索输入框 */}
          <div className="mb-8 max-w-xl mx-auto">
            <form
              action="/search"
              method="GET"
              className="relative"
              onSubmit={(e) => {
                const formData = new FormData(e.currentTarget);
                const q = formData.get('q')?.toString().trim();
                if (!q) e.preventDefault();
              }}
            >
              <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
              <input
                name="q"
                type="text"
                defaultValue={query}
                placeholder="搜索文章标题、内容、标签..."
                className="w-full h-12 rounded-full border bg-card pl-12 pr-4 text-base shadow-sm transition-all focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
              />
            </form>
          </div>

          {/* 搜索结果 */}
          {query ? (
            results.length > 0 ? (
              <div className="space-y-6">
                {results.map(({ article, excerpt }) => (
                  <PostCard
                    key={article.id}
                    article={article}
                    excerpt={excerpt}
                    highlightQuery={query}
                    author={settings.author}
                    showAuthorAvatar={false}
                  />
                ))}
              </div>
            ) : (
              <div className="text-center py-16">
                <div className="bg-card border rounded-xl p-12 max-w-md mx-auto">
                  <FileX className="h-16 w-16 mx-auto text-muted-foreground mb-4" />
                  <h2 className="text-2xl font-bold font-headline mb-2">
                    未找到结果
                  </h2>
                  <p className="text-muted-foreground mb-4">
                    没有找到与 "<span className="font-semibold text-foreground">{query}</span>" 相关的文章
                  </p>
                  <div className="text-sm text-muted-foreground">
                    建议:
                    <ul className="mt-2 space-y-1">
                      <li>• 检查关键词拼写</li>
                      <li>• 尝试使用更简单的关键词</li>
                      <li>• 尝试搜索标签</li>
                    </ul>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="text-center py-16">
              <div className="bg-card border rounded-xl p-12 max-w-md mx-auto">
                <Search className="h-16 w-16 mx-auto text-muted-foreground mb-4" />
                <h2 className="text-2xl font-bold font-headline mb-2">
                  开始搜索
                </h2>
                <p className="text-muted-foreground">
                  在上方输入框输入关键词，搜索文章标题、内容或标签
                </p>
              </div>
            </div>
          )}

          {/* 热门标签 */}
          {query && results.length === 0 && (
            <div className="mt-12 text-center">
              <h3 className="text-sm font-semibold text-muted-foreground mb-4">
                或者浏览这些标签
              </h3>
              <div className="flex flex-wrap justify-center gap-2">
                {Array.from(
                  new Set(articles.flatMap((a) => a.tags ?? []))
                )
                  .slice(0, 8)
                  .map((tag) => (
                    <Link
                      key={tag}
                      href={`/tags/${encodeURIComponent(tag)}`}
                      className="inline-flex items-center rounded-full border px-3 py-1 text-sm hover:bg-secondary transition-colors"
                    >
                      {tag}
                    </Link>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
