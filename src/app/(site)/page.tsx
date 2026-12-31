import ArticleListPage, { listMetadata } from '@/components/site/ArticleListPage';

export function generateMetadata() {
  return listMetadata({});
}

export default function HomePage() {
  return <ArticleListPage params={{}} />;
}
