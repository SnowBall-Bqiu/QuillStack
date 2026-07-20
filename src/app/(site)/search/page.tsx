import type { Metadata } from 'next';
import { Suspense } from 'react';
import { getArticles, getSiteSettings } from '@/lib/data';
import SearchPageClient from './SearchPageClient';

export const metadata: Metadata = {
  title: '搜索 | QuillStack',
  description: '搜索博客文章',
};

export default async function SearchPage() {
  const articles = await getArticles();
  const settings = await getSiteSettings();

  return (
    <Suspense fallback={null}>
      <SearchPageClient articles={articles} settings={settings} />
    </Suspense>
  );
}
