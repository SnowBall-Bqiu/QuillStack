import { defaultLocale, sectionTitle } from '@/lib/reader-locale';
import { getSiteSettings, getArticles } from '@/lib/data';
import { pageAlternates } from '@/lib/seo';
import { BreadcrumbSchema, createHomeBreadcrumb } from '@/components/seo';
import { ArchivesView } from '@/components/site/ArchiveTimeline';

export async function generateMetadata() {
  const settings = await getSiteSettings();
  return { title: sectionTitle(settings.i18n, '/archives')!, description: defaultLocale(settings.i18n) === 'en' ? 'Browse all published posts by year and month.' : '按年月回顾所有公开文章', alternates: pageAlternates(settings, '/archives') };
}

export default async function ArchivesPage() {
  const [settings, articles] = await Promise.all([getSiteSettings(), getArticles()]);
  return (
    <>
      <BreadcrumbSchema settings={settings} items={[createHomeBreadcrumb(settings), { name: sectionTitle(settings.i18n, '/archives')!, path: '/archives' }]} />
      <ArchivesView settings={settings} articles={articles} />
    </>
  );
}
