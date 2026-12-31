import type { Metadata } from 'next';
import ArticlePage, { generateArticleMetadata } from '@/components/site/ArticlePage';
import {
  ensureStaticArticleRouteSegments,
  getPostArticleRouteSegments,
} from '@/lib/article-routes';

type PostAliasPageProps = {
  params: Promise<{ idOrSlug: string }>;
};

export async function generateStaticParams() {
  if (process.env.QS_NEXT_MODE === 'isr') return [];
  return ensureStaticArticleRouteSegments(await getPostArticleRouteSegments())
    .map((idOrSlug) => ({ idOrSlug }));
}

export async function generateMetadata({ params }: PostAliasPageProps): Promise<Metadata> {
  return generateArticleMetadata((await params).idOrSlug, 'post');
}

export default async function PostAliasPage({ params }: PostAliasPageProps) {
  return <ArticlePage prefix="post" idOrSlug={(await params).idOrSlug} />;
}
