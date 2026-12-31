import { defaultLocale, sectionTitle } from '@/lib/reader-locale';
import { Suspense } from 'react';
import { getSiteSettings } from '@/lib/data';
import { pageAlternates } from '@/lib/seo';
import { BreadcrumbSchema, createHomeBreadcrumb } from '@/components/seo';
import SearchView from '@/components/site/SearchView';
import SearchPageClient from './SearchPageClient';

export async function generateMetadata() {
  const settings = await getSiteSettings();
  return {
    title: sectionTitle(settings.i18n, '/search')!,
    description: defaultLocale(settings.i18n) === 'en' ? 'Search blog posts.' : '搜索博客文章',
    alternates: pageAlternates(settings, '/search'),
    robots: { index: false, follow: true },
  };
}

export default async function SearchPage() {
  const settings = await getSiteSettings();
  const english = defaultLocale(settings.i18n) === 'en';
  return (
    <>
      <BreadcrumbSchema settings={settings} items={[createHomeBreadcrumb(settings), { name: sectionTitle(settings.i18n, '/search')!, path: '/search' }]} />
      <Suspense fallback={<div data-requires-script=""><SearchView settings={settings} query="" /></div>}>
        <SearchPageClient settings={settings} />
      </Suspense>
      <noscript>
        <div className="container mx-auto max-w-2xl space-y-4 px-6 pb-20 pt-32">
          <h1 className="font-headline text-3xl font-bold">{english ? 'Search' : '站内搜索'}</h1>
          <p>{english ? 'Search requires JavaScript.' : '站内搜索需要启用 JavaScript。'}</p>
          <div className="flex gap-6 underline underline-offset-4">
            <a href="/archives">{english ? 'Archives' : '文章归档'}</a>
            <a href="/category">{english ? 'Categories' : '文章分类'}</a>
            <a href="/tags">{english ? 'Tags' : '标签云'}</a>
          </div>
        </div>
      </noscript>
    </>
  );
}
