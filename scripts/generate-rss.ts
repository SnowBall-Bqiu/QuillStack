import fs from 'fs/promises';
import path from 'path';
import {
  loadSiteDocumentSync,
  loadSiteSettingsSync,
} from '../src/lib/content-config';
import { publishedArticles } from '../src/lib/publication';
import { generateRssXml } from '../src/lib/feeds';

async function writeRssFile(filePath: string, content: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf-8');
}

async function main() {
  console.log('🚀 开始生成 RSS...\n');

  const settings = loadSiteSettingsSync();
  const rssConfig = settings.seo?.rss;
  const publicOutputPath = path.join(process.cwd(), 'public', 'rss.xml');
  const outputs = [publicOutputPath];
  // Standalone build:rss still refreshes out/. A multi-step build only writes
  // public/ and lets Next copy the result to the staged export.
  if (process.env.QS_PUBLIC_ONLY !== '1') outputs.push(path.resolve('out', 'rss.xml'));

  if (rssConfig?.enabled === false) {
    await Promise.all(outputs.map((file) => fs.rm(file, { force: true })));
    console.log('⏭️  RSS 功能已禁用，跳过生成');
    return;
  }

  const siteUrl = settings.seo?.siteUrl?.replace(/\/+$/, '');
  if (!siteUrl) {
    console.error('❌ 错误: 未配置站点 URL');
    console.error('   请在 content/settings.yaml 中设置 seo.siteUrl，例如: https://example.com');
    process.exit(1);
  }

  const articles = publishedArticles(loadSiteDocumentSync().articles);
  const rssXml = generateRssXml(siteUrl, settings, articles);

  await Promise.all(outputs.map((file) => writeRssFile(file, rssXml)));

  console.log('✅ RSS 生成成功！');
  for (const file of outputs) console.log('   📄 ' + file);
  console.log(`   📝 文章数量: ${articles.length}`);
}

main().catch((error) => {
  console.error('❌ 生成 RSS 时出错:', error);
  process.exit(1);
});
