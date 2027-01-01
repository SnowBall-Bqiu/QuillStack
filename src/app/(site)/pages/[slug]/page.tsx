import { readerIdentity } from '@/lib/reader-locale';
import { notFound } from 'next/navigation';
import { loadSiteDocument, loadSiteSettings } from '@/lib/content-config';
import { publishedArticles } from '@/lib/publication';
import { EMPTY_ARTICLE_ROUTE_SEGMENT } from '@/lib/article-routes';
import { readArticleBody, summarizeArticle } from '@/lib/data';
import { pageAlternates } from '@/lib/seo';
import { routeSegment } from '@/lib/server-visibility';
import { readImageManifest } from '@/lib/image-variants';
import PostHeader from '@/components/site/PostHeader';
import { staticReaderMarkdown } from '@/lib/static-markdown';
import GitHubComments from '@/components/site/GitHubComments';
import { StaticMetrics } from '@/components/site/Activity';
import ArticleReader from '@/components/site/ArticleReader';

type Props = {params: Promise<{slug:string}>};

async function pages() {
  return publishedArticles((await loadSiteDocument()).pages ?? []);
}
export async function generateStaticParams() {
  if (process.env.QS_NEXT_MODE === 'isr') return [];
  const entries = await pages();
  return entries.length ? entries.map(({slug})=>({slug})) : [{slug:EMPTY_ARTICLE_ROUTE_SEGMENT}];
}
async function resolve(props:Props){
  const {slug}=await props.params;
  const key=routeSegment(slug);
  const source=(await pages()).find(page=>page.slug===key);
  if (!source) notFound();
  const settings=await loadSiteSettings();
  const alternates=pageAlternates(settings,'/pages/'+encodeURIComponent(source.slug));
  return {source,settings,alternates};
}
export async function generateMetadata(props:Props){
  const {source,settings,alternates}=await resolve(props);
  const images=[new URL(source.imageUrl || '/og/home.jpg',alternates.canonical).href];
  return {title:source.title, description:source.excerpt, alternates,
    openGraph:{title:source.title,description:source.excerpt,url:alternates.canonical,images},
    twitter:{card:'summary_large_image',title:source.title,description:source.excerpt,images,
      creator:settings.seo?.twitterHandle}};
}
export default async function Page(props:Props){
  const {source,settings,alternates}=await resolve(props);
  const content=await readArticleBody(source);
  const images=(await readImageManifest())['page:'+source.id];
  const article={...summarizeArticle(source,content,undefined,images),content,imageVariants:images?.inline};
  return <><PostHeader article={article}/>
    <div className="relative"><ArticleReader sanitize={staticReaderMarkdown} article={article} identity={readerIdentity(settings)} author={settings.author}
      canonicalUrl={alternates.canonical}
      metrics={settings.readerServices?.communityUrl && <StaticMetrics key={article.id} origin={settings.readerServices.communityUrl}
        kind="page" id={article.id} slug={article.slug}/>}>
      {settings.readerServices?.comments && settings.readerServices.comments !== 'off' &&
        <GitHubComments key={article.id} config={settings.readerServices} kind="page" id={article.id}/>}
    </ArticleReader></div></>;
}
