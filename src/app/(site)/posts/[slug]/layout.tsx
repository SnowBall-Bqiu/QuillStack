import type { ReactNode } from 'react';
import ArticleRouteLayout from '@/components/site/ArticleRouteLayout';

export default async function PostLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  return (
    <ArticleRouteLayout idOrSlug={(await params).slug}>
      {children}
    </ArticleRouteLayout>
  );
}
