import { defaultLocale, sectionTitle } from '@/lib/reader-locale';
import { getSiteSettings, getAboutContent } from '@/lib/data';
import { pageAlternates, truncateDescription } from '@/lib/seo';
import { BreadcrumbSchema, createHomeBreadcrumb } from '@/components/seo';
import { staticReaderMarkdown } from '@/lib/static-markdown';
import AboutView from '@/components/site/AboutView';

export async function generateMetadata() {
  const settings = await getSiteSettings();
  return { title: sectionTitle(settings.i18n, '/about')!, description: truncateDescription((defaultLocale(settings.i18n) === 'en' && settings.i18n?.en?.bio?.trim()) || settings.header.bio), alternates: pageAlternates(settings, '/about') };
}

export default async function AboutPage() {
  const [settings, content] = await Promise.all([getSiteSettings(), getAboutContent()]);
  return (
    <>
      <BreadcrumbSchema settings={settings} items={[createHomeBreadcrumb(settings), { name: sectionTitle(settings.i18n, '/about')!, path: '/about' }]} />
      <AboutView sanitize={staticReaderMarkdown} settings={settings} content={content} />
    </>
  );
}
