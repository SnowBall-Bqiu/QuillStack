import type { Metadata } from 'next';
import ArticlePage, { generateArticleMetadata } from '@/components/site/ArticlePage';
import {
  ensureStaticArticleRouteSegments,
  getPostArticleRouteSegments,
} from '@/lib/article-routes';

type PostAliasPageProps = {
  params: Promise<{ idOrSlug: string }>;
};

export const dynamicParams = false;

export async function generateStaticParams() {
  return ensureStaticArticleRouteSegments(await getPostArticleRouteSegments())
    .map((idOrSlug) => ({ idOrSlug }));
}

export async function generateMetadata({ params }: PostAliasPageProps): Promise<Metadata> {
  return generateArticleMetadata((await params).idOrSlug);
}

export default async function PostAliasPage({ params }: PostAliasPageProps) {
  return <ArticlePage idOrSlug={(await params).idOrSlug} />;
}
