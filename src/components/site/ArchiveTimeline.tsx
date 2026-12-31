import { ReaderText } from './ReaderLanguage';
import { archiveGroups, dateLabel, type ReaderArticle } from '@/lib/reader';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import type { SiteSettings } from '@/lib/types';
import CollectionExport, { type ExportProps } from './CollectionExport';
import SiteHero from './SiteHero';

export function ArchivesView({ settings, articles, load }: {
  settings: SiteSettings; articles: Array<ReaderArticle & { selectionKey?: string }>; load?:ExportProps['load'];
}) {
  return (
    <>
      <SiteHero settings={settings} title="文章归档" description={'共 ' + articles.length + ' 篇文章'} size="medium" />
      <div className="container mx-auto px-5 pt-24">
        <CollectionExport site={{siteTitle:settings.siteTitle,siteDescription:settings.siteDescription,
          author:settings.author,i18n:settings.i18n,origin:settings.seo?.siteUrl}} load={load}
          items={articles.map(({id,slug,title,publishedAt,selectionKey})=>({id,slug,title,publishedAt,selectionKey}))} />
        <ArchiveTimeline articles={articles} />
      </div>
    </>
  );
}

export default function ArchiveTimeline({ articles }: { articles: ReaderArticle[] }) {
  const years = archiveGroups(articles);
  if (!years.size) return <p className="py-12 text-center text-muted-foreground"><ReaderText>暂无文章</ReaderText></p>;
  return (
    <div className="mx-auto max-w-3xl space-y-12">
      {Array.from(years, ([year, months]) => (
        <section key={year}>
          <h2 className="mb-5 flex items-baseline gap-3 font-headline text-3xl font-bold">
            {year}
            <span className="text-sm font-normal text-muted-foreground">
              {Array.from(months.values()).reduce((count, list) => count + list.length, 0)} <ReaderText en="posts">篇</ReaderText>
            </span>
          </h2>
          <div className="ml-2 space-y-8 border-l pl-6 sm:pl-8">
            {Array.from(months, ([month, posts]) => (
              <div key={month}>
                <h3 className="relative mb-2 font-semibold">
                  <span className="absolute -left-[1.9rem] top-1.5 h-3 w-3 rounded-full bg-primary ring-4 ring-background sm:-left-[2.4rem]" />
                  <ReaderText en={new Intl.DateTimeFormat('en', { month: 'long', timeZone:'UTC' }).format(new Date(Date.UTC(2000, Number(month)-1)))}>{Number(month) + ' 月'}</ReaderText>
                </h3>
                <ul className="divide-y">
                  {posts.map(a => (
                    <li key={a.slug} className="flex items-baseline gap-4 py-3">
                      <time className="shrink-0 font-mono text-xs text-muted-foreground" dateTime={a.publishedAt}>
                        {dateLabel(a.publishedAt).slice(5)}
                      </time>
                      <a href={buildCanonicalArticlePath(a.slug)} className="min-w-0 break-words hover:underline">{a.title}</a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
