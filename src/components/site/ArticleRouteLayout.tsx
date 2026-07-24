import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import PostHeader from '@/components/site/PostHeader';
import { getArticle } from '@/lib/data';

export default async function ArticleRouteLayout({
  children,
  idOrSlug,
}: {
  children: ReactNode;
  idOrSlug: string;
}) {
  const article = await getArticle(idOrSlug);

  if (!article) {
    notFound();
  }

  return (
    <>
      <PostHeader article={article} />
      <div className="relative z-10">{children}</div>
    </>
  );
}
