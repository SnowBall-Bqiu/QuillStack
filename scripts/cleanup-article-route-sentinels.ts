import { rm } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY_ARTICLE_ROUTE_SEGMENT as empty } from '../src/lib/article-routes';
import { loadSiteDocumentSync } from '../src/lib/content-config';
import { publishedArticles } from '../src/lib/publication';
import { staticOutputDirectory } from '../src/lib/static-output';

async function main() {
  const outputRoot = path.resolve(staticOutputDirectory());
  const candidates: string[] = [];

  const routes = [
    `pages/${empty}`,
    `post/${empty}`, `posts/${empty}`, `page/${empty}`, `category/${empty}`,
    `category/${empty}/page/${empty}`, `tags/${empty}/page/${empty}`,
  ];
  // A real tag may match the sentinel, unlike a validated article/category ID.
  const hasTag = publishedArticles(loadSiteDocumentSync().articles)
    .some((article) => article.tags.includes(empty));
  if (!hasTag) routes.push(`tags/${empty}`);
  for (const route of routes) {
    candidates.push(
      path.join(outputRoot, `${route}.html`),
      path.join(outputRoot, `${route}.txt`),
      path.join(outputRoot, route, 'index.html'),
      path.join(outputRoot, route, 'index.txt')
    );
  }

  await Promise.all(candidates.map((filePath) => rm(filePath, { force: true })));
  console.log('✅ 已清理静态导出的内部文章路由哨兵');
}

main().catch((error) => {
  console.error('❌ 清理内部文章路由哨兵时出错:', error);
  process.exit(1);
});
