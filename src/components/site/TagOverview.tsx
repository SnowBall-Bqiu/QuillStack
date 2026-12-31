import { ReaderText } from './ReaderLanguage';
import type { ElementType } from 'react';
import { tagPath } from '@/lib/taxonomy';
import type { SiteSettings } from '@/lib/types';
import SiteHero from '@/components/site/SiteHero';
import { Badge } from '@/components/ui/badge';
import PixelBreadcrumb, { breadcrumbPresets } from '@/components/site/PixelBreadcrumb';
import { Tag } from 'lucide-react';

interface Props {
  settings: SiteSettings;
  sortedTags: [string, number][];
  articleCount: number;
  linkComponent?: ElementType;
}

export default function TagOverview({ settings, sortedTags, articleCount, linkComponent: Link = 'a' }: Props) {
  const total = sortedTags.reduce((sum, [, count]) => sum + count, 0);
  const maxCount = sortedTags[0]?.[1] ?? 0;
  const minCount = sortedTags[sortedTags.length - 1]?.[1] ?? 0;

  const getTagSize = (count: number) => {
    if (maxCount === minCount) return 'text-base';
    const ratio = (count - minCount) / (maxCount - minCount);
    if (ratio > 0.75) return 'text-xl';
    if (ratio > 0.5) return 'text-lg';
    if (ratio > 0.25) return 'text-base';
    return 'text-sm';
  };

  const getTagPadding = (count: number) => {
    if (maxCount === minCount) return 'px-3 py-1.5';
    const ratio = (count - minCount) / (maxCount - minCount);
    if (ratio > 0.75) return 'px-4 py-2';
    if (ratio > 0.5) return 'px-3.5 py-1.5';
    if (ratio > 0.25) return 'px-3 py-1.5';
    return 'px-2.5 py-1';
  };

  return (
    <>
      <SiteHero
        settings={settings}
        title="标签云"
        description={`共 ${sortedTags.length} 个标签，${articleCount} 篇文章`}
        size="medium"
      />
      <div className="container mx-auto px-4 py-8">
        <PixelBreadcrumb
          items={[
            breadcrumbPresets.home,
            { label: '标签' },
          ]}
        />
      </div>
      <div className="container mx-auto px-4 py-8">
        {sortedTags.length > 0 ? (
          <div className="max-w-4xl mx-auto">
            <div className="bg-card border rounded-xl shadow-lg p-5 sm:p-8">
              <div className="flex flex-wrap items-center justify-center gap-3">
                {sortedTags.map(([tag, count]) => (
                  <Link key={tag} className="min-w-0 max-w-full rounded-full [overflow-wrap:anywhere]" href={tagPath(tag, settings.tagAliases)}>
                    <Badge
                      variant="secondary"
                      className={`${getTagSize(count)} ${getTagPadding(count)} font-medium hover:bg-primary hover:text-primary-foreground transition-all duration-200 cursor-pointer`}
                    >
                      <Tag className="h-3 w-3 mr-1 inline" />
                      {tag}
                      <span className="ml-1.5 opacity-60 font-mono text-xs">({count})</span>
                    </Badge>
                  </Link>
                ))}
              </div>
            </div>
            {/* 标签统计 */}
            <div className="mt-8 grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-card border rounded-lg p-4 text-center">
                <div className="text-2xl font-bold font-mono text-foreground">{sortedTags.length}</div>
                <div className="text-sm text-muted-foreground"><ReaderText>标签总数</ReaderText></div>
              </div>
              <div className="bg-card border rounded-lg p-4 text-center">
                <div className="text-2xl font-bold font-mono text-foreground">{articleCount}</div>
                <div className="text-sm text-muted-foreground"><ReaderText>文章总数</ReaderText></div>
              </div>
              <div className="bg-card border rounded-lg p-4 text-center">
                <div className="text-2xl font-bold font-mono text-foreground">
                  {sortedTags[0]?.[1] || 0}
                </div>
                <div className="text-sm text-muted-foreground"><ReaderText>最多文章</ReaderText></div>
              </div>
              <div className="bg-card border rounded-lg p-4 text-center">
                <div className="text-2xl font-bold font-mono text-foreground">
                  {sortedTags.length > 0 ? (total / sortedTags.length).toFixed(1) : '0'}
                </div>
                <div className="text-sm text-muted-foreground"><ReaderText>平均每标签</ReaderText></div>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-2xl mx-auto text-center py-16">
            <div className="bg-card border rounded-xl p-12">
              <Tag className="h-16 w-16 mx-auto text-muted-foreground mb-4" />
              <h2 className="text-2xl font-bold font-headline mb-2"><ReaderText>暂无标签</ReaderText></h2>
              <p className="text-muted-foreground">
                <ReaderText>还没有为文章添加标签，快去为文章添加标签吧！</ReaderText>
              </p>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
