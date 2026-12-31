import {
  loadFriendLinks,
  loadSiteDocumentSync,
  loadSiteSettingsSync,
} from '../src/lib/content-config';
import { readArticleBody } from '../src/lib/data';
import { publishedArticles } from '../src/lib/publication';

async function main() {
  const settings = loadSiteSettingsSync();
  if (!settings.seo?.siteUrl) throw new Error('请在 content/settings.yaml 中填写 seo.siteUrl，静态构建需要站点公开地址。');
  const siteDoc = loadSiteDocumentSync();
  const friends = await loadFriendLinks();
  const categories = new Set(settings.categories.map(({ id }) => id));
  const visible = publishedArticles(siteDoc.articles);
  for (const page of siteDoc.pages ?? []) await readArticleBody(page);
  for (const [index, article] of siteDoc.articles.entries()) {
    if (article.categoryId && !categories.has(article.categoryId)) {
      console.warn(`content/sitedoc.yaml articles.${index}.categoryId：未知分类 ${article.categoryId}，按未分类展示`);
    }
    try {
      await readArticleBody(article);
    } catch (error) {
      throw new Error(`content/sitedoc.yaml articles.${index}.contentPath：文章「${article.title}」的正文文件 ${article.contentPath}`, { cause: error });
    }
  }

  console.log('✅ 内容配置校验通过');
  console.log(`   - settings.yaml: ${settings.categories.length} 个分类`);
  console.log(`   - sitedoc.yaml: ${siteDoc.articles.length} 篇文章，公开 ${visible.length} 篇`);
  console.log(`   - friends.yaml: ${friends.links.length} 个友链`);
}

main().catch((error) => {
  console.error('❌ 内容配置校验失败:', error);
  process.exit(1);
});
