import { mapBounded } from '../src/lib/file-cache';
import { readerCategories } from '../src/lib/taxonomy';
import { createHash } from 'node:crypto';
import { constants, copyFile, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { marked } from 'marked';
import { searchText } from '../src/lib/search-text';
import sharp from 'sharp';
import { loadSiteDocument, loadSiteSettings } from '../src/lib/content-config';
import { readArticleBody, summarizeArticle } from '../src/lib/data';
import { imageManifestPath, type ArticleImages, type ImageVariants } from '../src/lib/image-variants';
import { publishedArticles } from '../src/lib/publication';

const publicRoot = path.resolve('public');
const outputDir = path.join(publicRoot, '_qs-images');
const generated = new Map<string, Promise<unknown>>();

function localImages(markdown: string) {
  const images = new Set<string>();
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === 'image') images.add(token.href);
    if (token.type === 'html') {
      for (const match of token.raw.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) {
        images.add(match[1]);
      }
    }
  });
  return images;
}

async function resizeImage(url: string): Promise<ArticleImages['cover']> {
  if (!/^\/(?!\/)/.test(url)) return undefined;
  const filename = decodeURIComponent(url.split(/[?#]/)[0]);
  if (!/\.(png|jpe?g|webp|avif)$/i.test(filename)) return undefined;
  const candidate = path.resolve(publicRoot, '.' + filename);
  if (!candidate.startsWith(publicRoot + path.sep)) return undefined;
  const [actual, root] = await Promise.all([realpath(candidate), realpath(publicRoot)]);
  const relative = path.relative(root, actual);
  if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return undefined;
  const bytes = await readFile(actual);
  const metadata = await sharp(bytes).metadata();
  if (!metadata.width || !metadata.height || (metadata.pages ?? 1) > 1) return undefined;
  const rotated = (metadata.orientation ?? 1) >= 5;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
  const entries = [];
  for (const size of new Set([480, 768, 1200, 1920].map((v) => Math.min(v, width)))) {
    const output = id + '-' + size + '.webp';
    let pending = generated.get(output);
    if (!pending) {
      pending = sharp(bytes).autoOrient().resize({ width: size }).webp({ quality: 82 })
        .toFile(path.join(outputDir, output));
      generated.set(output, pending);
    }
    await pending;
    entries.push('/_qs-images/' + output + ' ' + size + 'w');
  }
  return { srcSet: entries.join(', '), width, height };
}

const cache = new Map<string, ReturnType<typeof resizeImage>>();
function imageFor(url: string) {
  if (!cache.has(url)) {
    cache.set(url, resizeImage(url).catch(error => {
      console.warn('本地图片无法转换，保留原地址', url, (error as Error).message);
      return undefined;
    }));
  }
  return cache.get(url)!;
}

async function main() {
  sharp.concurrency(Math.min(2, sharp.concurrency()));
  const [doc, settings] = await Promise.all([loadSiteDocument(), loadSiteSettings()]);
  const categories = new Map(readerCategories(settings.categories, publishedArticles(doc.articles).map(a => a.categoryId)).map(c => [c.id, c]));
  const manifest: Record<string, ArticleImages> = Object.create(null);
  await mkdir(outputDir, { recursive: true });
  // An app/favicon.ico would make Next add an extra icon to every page,
  // even when the owner configured a custom one. Preserve a supplied override.
  try {
    await copyFile(new URL('../src/app/site-icon.ico', import.meta.url),
      path.join(publicRoot, 'favicon.ico'), constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  async function optimize(article: (typeof doc.articles)[number], key:string) {
    const content = await readArticleBody(article);
    const cover = article.imageUrl ? await imageFor(article.imageUrl) : undefined;
    const inline: ImageVariants = {};
    for (const url of localImages(content)) {
      const variant = await imageFor(url);
      if (variant) inline[url] = variant;
    }
    if (cover || Object.keys(inline).length) manifest[key] = { cover, inline };
    return { content, cover };
  }
  await mapBounded(publishedArticles(doc.pages ?? []), 3, async page => { await optimize(page,'page:'+page.id); });
  const index = await mapBounded(publishedArticles(doc.articles), 3, async article => {
    const { content, cover } = await optimize(article,article.id);
    return {
      ...summarizeArticle(article, content, categories.get(article.categoryId ?? ''), { cover }),
      content: searchText(content),
    };
  });

  // Prune only derivative files created by this script, never source media.
  for (const entry of await readdir(outputDir, { withFileTypes: true })) {
    if (entry.isFile() && /^[a-f0-9]{24}-\d+\.webp$/.test(entry.name) && !generated.has(entry.name)) {
      await rm(path.join(outputDir, entry.name));
    }
  }
  await mkdir(path.dirname(imageManifestPath()), { recursive: true });
  await writeFile(imageManifestPath(), JSON.stringify(Object.fromEntries(Object.keys(manifest).sort().map(key => [key, manifest[key]]))));
  await writeFile(path.join(publicRoot, 'search-index.json'), JSON.stringify(index));
  console.log('搜索索引已生成，公开文章 %d 篇，响应式图片 %d 张', index.length, generated.size);
}

main().catch((error) => {
  console.error('搜索索引生成失败', error);
  process.exitCode = 1;
});
