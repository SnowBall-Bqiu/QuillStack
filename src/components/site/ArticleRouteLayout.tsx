import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import PostHeader from '@/components/site/PostHeader';
import { getRoutedArticle } from '@/lib/data';

export default async function ArticleRouteLayout({
  children,
  idOrSlug,
  prefix = 'posts',
}: {
  children: ReactNode;
  idOrSlug: string;
  prefix?: 'post'|'posts';
}) {
  const article = await getRoutedArticle(idOrSlug, prefix);

  if (!article) {
    notFound();
  }

  return (
    <>
      <PostHeader article={article} />
      <div className="relative">{children}</div>
    </>
  );
}
