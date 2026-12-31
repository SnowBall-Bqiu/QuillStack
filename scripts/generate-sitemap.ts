import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadSiteDocumentSync, loadSiteSettingsSync } from '../src/lib/content-config';
import { publishedArticles } from '../src/lib/publication';
import { generateSitemapXml } from '../src/lib/feeds';
import { sitemapEntries } from '../src/lib/discovery';

async function main() {
  const settings = loadSiteSettingsSync();
  const outputs = [path.resolve('public', 'sitemap.xml')];
  if (process.env.QS_PUBLIC_ONLY !== '1') outputs.push(path.resolve('out', 'sitemap.xml'));
  if (!settings.sitemap?.enabled) {
    await Promise.all(outputs.map((file) => rm(file, { force: true })));
    console.log('站点地图已禁用');
    return;
  }

  const siteUrl = settings.seo?.siteUrl;
  if (!siteUrl) throw new Error('请在 content/settings.yaml 中设置 seo.siteUrl');
  const siteDoc = loadSiteDocumentSync();
  const entries = sitemapEntries(publishedArticles(siteDoc.articles), settings, publishedArticles(siteDoc.pages ?? []));
  const xml = generateSitemapXml(siteUrl, settings, entries);

  await Promise.all(outputs.map(async (file) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, xml, 'utf8');
  }));
  console.log('站点地图已生成，包含 %d 个地址', entries.length);
}

main().catch((error) => {
  console.error('生成站点地图失败', error);
  process.exitCode = 1;
});
