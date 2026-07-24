import { rm } from 'node:fs/promises';
import path from 'node:path';
import { buildArticlePath } from '../src/lib/article-paths';
import { EMPTY_ARTICLE_ROUTE_SEGMENT } from '../src/lib/article-routes';

async function main() {
  const outputRoot = path.join(process.cwd(), 'out');
  const candidates: string[] = [];

  for (const prefix of ['post', 'posts'] as const) {
    const route = buildArticlePath(prefix, EMPTY_ARTICLE_ROUTE_SEGMENT).slice(1);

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
