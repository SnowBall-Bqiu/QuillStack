import ArticleListPage, { listMetadata, listParams } from '@/components/site/ArticleListPage';

type Props = { params: Promise<{ slug: string; page: string }> };

export async function generateStaticParams() {
  if (process.env.QS_NEXT_MODE === 'isr') return [];
  return listParams('category', true);
}

export async function generateMetadata({ params }: Props) {
  return listMetadata(await params);
}

export default async function Listing({ params }: Props) {
  return <ArticleListPage params={await params} />;
}
