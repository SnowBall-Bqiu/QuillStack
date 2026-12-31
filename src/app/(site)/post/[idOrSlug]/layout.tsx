import type { ReactNode } from 'react';
import ArticleRouteLayout from '@/components/site/ArticleRouteLayout';

export default async function PostAliasLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ idOrSlug: string }>;
}) {
  return (
    <ArticleRouteLayout prefix="post" idOrSlug={(await params).idOrSlug}>
      {children}
    </ArticleRouteLayout>
  );
}
