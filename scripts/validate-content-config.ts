import { stat } from 'node:fs/promises';
import {
  loadFriendLinks,
  loadSiteDocumentSync,
  loadSiteSettingsSync,
} from '../src/lib/content-config';
import { resolveArticleContentPath } from '../src/lib/article-content';

async function main() {
  const settings = loadSiteSettingsSync();
  const siteDoc = loadSiteDocumentSync();
  const friends = await loadFriendLinks();

  for (const article of siteDoc.articles) {
    const resolvedPath = resolveArticleContentPath(article.contentPath);
    let fileStats;

    try {
      fileStats = await stat(resolvedPath);
    } catch {
      throw new Error(
        `文章 "${article.title}" 的正文文件不存在：${article.contentPath}\n解析路径：${resolvedPath}`
      );
    }

    if (!fileStats.isFile()) {
      throw new Error(`文章 "${article.title}" 的 contentPath 不是文件：${article.contentPath}`);
    }
  }

  console.log('✅ 内容配置校验通过');
  console.log(`   - settings.yaml: ${settings.categories.length} 个分类`);
  console.log(`   - sitedoc.yaml: ${siteDoc.articles.length} 篇文章，正文文件均可读取`);
  console.log(`   - friends.yaml: ${friends.links.length} 个友链`);
}

main().catch((error) => {
  console.error('❌ 内容配置校验失败:', error);
  process.exit(1);
});
