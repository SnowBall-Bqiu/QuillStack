import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { stringify } from 'yaml';
import { localContentSource } from '../src/lib/content-source';
import {
  jsonContentSource,
  cmsContentSource,
  publicBundle,
  type ContentBundle,
} from '../src/lib/source-adapters';
import { errorMessage } from '../src/lib/utils';

async function readSnapshot(file: string) {
  const bytes = await readFile(file);
  try {
    // Decode the optional UTF-8 BOM, but never silently replace damaged text.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error('无法解析输入文件，请提供 UTF-8 编码的有效 JSON 快照。');
  }
}

async function project(bundle: ContentBundle) {
  const { buildTemplate } = await import('./build-template.mjs');
  const files: Record<string, Uint8Array> = unzipSync(await buildTemplate());
  const source = jsonContentSource(bundle);
  const doc = await source.document();
  for (const [name, data] of Object.entries({
    settings: bundle.settings,
    friends: bundle.friends,
    sitedoc: doc,
  })) {
    files['content/' + name + '.yaml'] = strToU8(stringify(data, { lineWidth: 0 }));
  }
  for (const item of [...doc.articles, ...(doc.pages ?? [])])
    files[item.contentPath] = strToU8(await source.body(item));
  if (bundle.about !== undefined) files['content/about.md'] = strToU8(bundle.about);
  files['public/'] = new Uint8Array();
  return zipSync(files, { level: 6 });
}

async function main() {
  const {
    values: { from, input, output },
  } = parseArgs({
    options: {
      from: { type: 'string' },
      input: { type: 'string' },
      output: { type: 'string' },
    },
  });
  const ext = path.extname(output || '').toLowerCase();
  if (
    !output ||
    !['.zip', '.json'].includes(ext) ||
    !(from === 'local' ? !input : (from === 'json' || from === 'cms') && input)
  ) {
    throw new Error(
      '用法 npm run source:convert -- --from local|json|cms [--input 文件或 CMS 地址] --output 新文件.json 或 新文件.zip',
    );
  }
  const source =
    from === 'cms'
      ? await cmsContentSource(input!)
      : from === 'json'
        ? jsonContentSource(await readSnapshot(input!))
        : localContentSource;
  const bundle = await publicBundle(source);
  // Validate identity collisions and all generated paths before opening a file.
  jsonContentSource(bundle);
  const data = ext === '.zip' ? await project(bundle) : JSON.stringify(bundle, null, 2) + '\n';
  await writeFile(output, data, { flag: 'wx' });
  console.log(
    '已导出公开内容',
    bundle.articles.length,
    '篇文章，',
    bundle.pages.length,
    '个独立页面。',
  );
  console.log('输出文件', output, '。不包含媒体文件，独立部署前请核对媒体地址。');
  if (ext === '.zip' && !bundle.settings.seo?.siteUrl) {
    console.warn('构建前请在 content/settings.yaml 填写 seo.siteUrl 和 seo.fallbackOgImage。');
  }
  if (from === 'cms' || bundle.settings.readerServices?.umamiWebsiteId) {
    console.log('跨域部署前请核对 seo.siteUrl、Umami 网站归属、域名和同源代理配置。');
  }
}
main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
