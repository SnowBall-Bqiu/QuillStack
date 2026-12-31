import type { ReaderArticle } from '@/lib/reader';
import { ReaderText } from './ReaderLanguage';
import { CoverImage } from './CoverImage';

export default function PostHeader({ article }: { article: ReaderArticle }) {
  if (article.pageTemplate==='product') return (
    <header className="qs-product-head -mb-20">
      <div className="container mx-auto flex flex-col items-center gap-8 px-6 pb-28 pt-32 md:flex-row md:gap-14">
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <h1 className="font-headline text-4xl font-bold tracking-tight md:text-5xl">{article.title}</h1>
          {article.excerpt && <p className="mt-5 max-w-xl text-base leading-relaxed text-white/90 md:text-lg">{article.excerpt}</p>}
          <a className="mt-6 inline-flex rounded-md bg-white px-4 py-2 font-semibold text-slate-900 hover:underline"
            href={'#reader-body-'+encodeURIComponent(article.slug)}><ReaderText en="Explore details">查看详情</ReaderText></a>
        </div>
        {article.imageUrl && <picture className="relative block aspect-[16/10] w-full overflow-hidden rounded-xl md:w-[46%]">
          {article.imageSrcSet && <source type="image/webp" srcSet={article.imageSrcSet} sizes="(max-width: 768px) 100vw,46vw"/>}
          <CoverImage src={article.imageUrl} alt={article.imageHint||article.title} hint={article.imageHint} priority
            width={article.imageWidth} height={article.imageHeight} sizes="(max-width: 768px) 100vw,46vw"
            className="aspect-[16/10] w-full object-cover"/>
        </picture>}
      </div>
    </header>
  );
  return (
    <header data-post-header={article.pageTemplate ?? 'article'} className="-mb-20 bg-card text-card-foreground">
      <div className="relative flex min-h-[40vh] w-full items-center justify-center text-center text-white">
        {article.imageUrl && (
          <picture className="absolute inset-0">
            {article.imageSrcSet && <source type="image/webp" srcSet={article.imageSrcSet} sizes="100vw" />}
            <CoverImage
              src={article.imageUrl}
              alt={article.imageHint || article.title}
              hint={article.imageHint}
              width={article.imageWidth}
              height={article.imageHeight}
              className="h-full w-full object-cover"
              priority sizes="100vw"
            />
          </picture>
        )}
        <div className="absolute inset-0 bg-black/50 transition-colors duration-300 dark:bg-black/60" />
        <div className="relative z-10 mx-auto flex min-w-0 max-w-4xl flex-col items-center px-4 py-16">
          <h1 className="max-w-full font-headline text-4xl font-bold tracking-tight [overflow-wrap:anywhere] md:text-5xl">
            {article.title}
          </h1>
        </div>
      </div>
    </header>
  );
}
