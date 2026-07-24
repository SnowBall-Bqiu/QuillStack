import {
  loadFriendLinks,
  loadSiteDocumentSync,
  loadSiteSettingsSync,
} from '../src/lib/content-config';

async function main() {
  const settings = loadSiteSettingsSync();
  const siteDoc = loadSiteDocumentSync();
  const friends = await loadFriendLinks();

  console.log('✅ 内容配置校验通过');
  console.log(`   - settings.yaml: ${settings.categories.length} 个分类`);
  console.log(`   - sitedoc.yaml: ${siteDoc.articles.length} 篇文章`);
  console.log(`   - friends.yaml: ${friends.links.length} 个友链`);
}

main().catch((error) => {
  console.error('❌ 内容配置校验失败:', error);
  process.exit(1);
});
