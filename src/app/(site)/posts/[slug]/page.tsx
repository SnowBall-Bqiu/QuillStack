import type { Metadata } from 'next';
import ArticlePage, { generateArticleMetadata } from '@/components/site/ArticlePage';
import {
  ensureStaticArticleRouteSegments,
  getPostsArticleRouteSegments,
} from '@/lib/article-routes';

type PostPageProps = {
  params: Promise<{ slug: string }>;
};

export async function generateStaticParams() {
  if (process.env.QS_NEXT_MODE === 'isr') return [];
  return ensureStaticArticleRouteSegments(await getPostsArticleRouteSegments())
    .map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: PostPageProps): Promise<Metadata> {
  return generateArticleMetadata((await params).slug);
}

export default async function PostPage({ params }: PostPageProps) {
  return <ArticlePage idOrSlug={(await params).slug} />;
}
