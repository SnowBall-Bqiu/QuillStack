import { ReaderText } from './ReaderLanguage';
import type { ElementType } from 'react';
import type { SiteSettings } from '@/lib/types';
import { Card, CardContent } from '@/components/ui/card';
import { FolderArchive } from 'lucide-react';
import SiteHero from '@/components/site/SiteHero';
import PixelBreadcrumb, { breadcrumbPresets } from '@/components/site/PixelBreadcrumb';

interface Props {
  settings: SiteSettings;
  categoryCounts: (SiteSettings['categories'][number] & { count: number })[];
  articleCount: number;
  linkComponent?: ElementType;
}

export default function CategoryOverview({ settings, categoryCounts, articleCount, linkComponent: Link = 'a' }: Props) {
  const categories = settings.categories;

  return (
    <>
      <SiteHero settings={settings} size="medium" headingAs="p" />
      <div className="container mx-auto px-5 -mt-8">
        <PixelBreadcrumb
          items={[
            breadcrumbPresets.home,
            { ...breadcrumbPresets.category, label: '分类' }
          ]}
        />
      </div>

      {/* 45° 网格背景 */}
      <div className="relative">
        <div className="absolute inset-0 opacity-5 dark:opacity-10">
          <div className="h-full w-full" style={{
            backgroundImage: `
              repeating-linear-gradient(
                45deg,
                transparent,
                transparent 10px,
                hsl(var(--primary)) 10px,
                hsl(var(--primary)) 20px
              )
            `
          }} />
        </div>

        <div className="container mx-auto px-5 py-12 md:py-16 relative z-10">
          <div className="max-w-4xl mx-auto">
            {/* 页面标题 */}
            <div className="text-center mb-12">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary/10 mb-4">
                <FolderArchive className="w-8 h-8 text-primary" />
              </div>
              <h1 className="text-4xl md:text-5xl font-bold font-headline mb-4"><ReaderText>文章分类</ReaderText></h1>
              <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
                <ReaderText>探索不同主题的文章，找到您感兴趣的内容</ReaderText>
              </p>
            </div>

            {/* 分类网格 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {categoryCounts.map((category) => (
                <Link
                  key={category.id}
                  href={`/category/${encodeURIComponent(category.id)}`}
                  className="group min-w-0 rounded-xl focus-visible:outline-ring"
                >
                  <Card className="
                    relative overflow-hidden
                    bg-card/50 backdrop-blur-sm
                    border-2 border-border
                    rounded-xl
                    transition-all duration-200
                    hover:-translate-y-1 hover:shadow-xl
                    hover:border-primary/30
                  ">
                    {/* 霓虹描边效果 */}
                    <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                      <div
                        className="absolute inset-0 rounded-xl"
                        style={{
                          background: `linear-gradient(45deg, transparent, color-mix(in srgb, ${category.color || 'gray'} 12%, transparent), transparent)`,
                        }}
                      />
                    </div>

                    <CardContent className="p-6 relative z-10">
                      <div className="flex items-start justify-between gap-2 mb-4">
                        <div className="flex items-center gap-3">
                          <div
                            className="w-4 h-4 rounded-full flex-shrink-0"
                            style={{ backgroundColor: category.color }}
                          />
                          <h2 className="text-xl font-bold font-mono [overflow-wrap:anywhere]">
                            <ReaderText category={category.id}>{category.name}</ReaderText>
                          </h2>
                        </div>

                        {/* LED 数字样式计数器 */}
                        <div className="
                          relative shrink-0 overflow-hidden
                          bg-background/80
                          border border-border
                          rounded-lg
                          px-3 py-1
                        ">
                          <span className="text-lg font-mono font-bold text-primary">
                            {category.count}
                          </span>
                          {/* 微光效果 */}
                          <div className="
                            absolute inset-0
                            bg-gradient-to-r from-transparent via-primary/20 to-transparent
                            animate-shimmer
                          " />
                        </div>
                      </div>

                      <p className="text-sm text-muted-foreground mb-4">
                        <ReaderText en={category.count ? category.count + " posts" : "No posts yet"}>{category.count > 0
                          ? `探索 ${category.count} 篇${category.name}相关的文章`
                          : '该分类下暂无文章'}</ReaderText>
                      </p>

                      {/* 线条装饰 */}
                      <div className="flex items-center gap-2">
                        <div
                          className="h-px flex-1"
                          style={{
                            background: `linear-gradient(to right, ${category.color}, transparent)`
                          }}
                        />
                        <span className="text-xs font-mono text-muted-foreground">
                          {category.count} POSTS
                        </span>
                      </div>
                    </CardContent>
                  </Card>
                </Link>
              ))}
            </div>

            {/* 统计信息 */}
            <div className="mt-12 pt-8 border-t">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                <div className="space-y-1">
                  <div className="text-2xl font-mono font-bold text-primary">
                    {categories.length}
                  </div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wider">
                    <ReaderText>分类</ReaderText>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-2xl font-mono font-bold text-primary">
                    {articleCount}
                  </div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wider">
                    <ReaderText>文章</ReaderText>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-2xl font-mono font-bold text-primary">
                    {categories.length ? Math.round(categoryCounts.reduce((sum, item) => sum + item.count, 0) / categories.length) : 0}
                  </div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wider">
                    <ReaderText>平均</ReaderText>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-2xl font-mono font-bold text-primary">
                    {categoryCounts.filter(c => c.count > 0).length}
                  </div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wider">
                    <ReaderText>活跃</ReaderText>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
