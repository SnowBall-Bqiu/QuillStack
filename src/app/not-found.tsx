import type { Metadata } from 'next';
import { getSiteSettings } from '@/lib/data';
import { defaultLocale } from '@/lib/reader-locale';
import { MissingPage } from '@/components/site/ReaderProblem';
import { ReaderLanguage } from '@/components/site/ReaderLanguage';

export async function generateMetadata():Promise<Metadata> {
  const english=defaultLocale((await getSiteSettings()).i18n)==='en';
  return {
    title: english?'Page not found':'找不到页面',
    description: english?'Go back home or browse the archives.':'链接可能已失效，请从首页或文章归档继续浏览。',
    openGraph:null,
    twitter:null,
  };
}

export default async function NotFound() {
  const settings=await getSiteSettings();
  return <ReaderLanguage config={settings.i18n} title={settings.siteTitle} description={settings.siteDescription}>
    <MissingPage/>
  </ReaderLanguage>;
}
