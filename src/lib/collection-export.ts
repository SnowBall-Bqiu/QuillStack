import { buildCanonicalArticlePath } from './article-paths';
import {
  collectionContent,
  downloadCollection,
  prepareImages,
  type BookDetails,
  type BookSource,
  type LoadImage,
} from './article-epub';
import { readerIdentity, articleLocale } from './reader-locale';
import type { SiteSettings } from './types';

export type ExportItem = {
  id?: string;
  selectionKey?: string;
  slug: string;
  title: string;
  publishedAt: string;
  private?: boolean;
};
export type LoadChapter = (
  item: ExportItem,
  signal: AbortSignal,
) => Promise<{ html: string; item: ExportItem; readerOrigin?: string }>;
export type ExportSite = Pick<SiteSettings, 'siteTitle' | 'siteDescription' | 'author' | 'i18n'> & {
  origin?: string;
};

// A slug can be reused between selecting an archive entry and loading it.
// Check published metadata as well to support older archives without IDs.
function assertSelected(selected: ExportItem, loaded: ExportItem) {
  if (
    selected.slug !== loaded.slug ||
    (selected.id && selected.id !== loaded.id) ||
    selected.title !== loaded.title ||
    Date.parse(selected.publishedAt) !== Date.parse(loaded.publishedAt) ||
    (loaded.private && !selected.private)
  ) throw new Error('Article changed');
}

async function staticChapter(
  item: ExportItem,
  signal: AbortSignal,
): Promise<BookSource['article']> {
  const path = buildCanonicalArticlePath(item.slug);
  const response = await fetch(path, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Article unavailable');
  // Templates are inert. Never insert fetched HTML or the site's scripts
  // into the live reader. Only the article body is serialized for export.
  const template = document.createElement('template');
  template.innerHTML = await response.text();
  const root = template.content.querySelector<HTMLElement>('article[data-print-article]');
  const body = root?.querySelector<HTMLElement>('.reader-prose');
  if (!body || root?.id !== 'reader-body-' + item.slug) throw new Error('Article content missing');
  if (item.id && root.dataset.articleId !== item.id) throw new Error('Article changed');
  const schemas = template.content.querySelectorAll('script[type="application/ld+json"]');
  for (const script of schemas) {
    let schema;
    try { schema = JSON.parse(script.textContent || ''); }
    catch { continue; }
    if (schema?.['@type'] !== 'Article') continue;
    assertSelected(item, { ...item, title: schema.headline, publishedAt: schema.datePublished });
    break;
  }
  // Streamed HTML can place the article under a hidden suspense container.
  // Heading visibility belongs to the selected article, not its outer shell.
  body.remove();
  return body;
}

// randomUUID is unavailable on plain HTTP LAN previews. getRandomValues is
// supported there and can supply a v4 UUID for the EPUB identifier too.
export function collectionId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (v, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + v.toString(16).padStart(2, '0'),
  ).join('');
}

let clearPrint: (() => void) | undefined;
async function printCollection(
  details: BookDetails,
  sources: BookSource[],
  request: LoadImage | undefined,
  signal: AbortSignal,
) {
  const { images, skipped } = await prepareImages(sources, request, signal);
  signal.throwIfAborted();
  clearPrint?.();
  const objectUrls: string[] = [];
  const main = document.createElement('section');
  main.setAttribute('data-print-collection', '');
  main.lang = details.language || 'zh-CN';
  const title = document.createElement('h1');
  title.textContent = details.title;
  const contents = document.createElement('ol');
  main.append(title, contents);
  let timer: number | undefined;
  let stopWaiting: (() => void) | undefined;
  function cleanup() {
    if (clearPrint !== cleanup) return;
    clearPrint = undefined;
    signal.removeEventListener('abort', cleanup);
    window.removeEventListener('afterprint', cleanup);
    window.clearTimeout(timer);
    main.remove();
    objectUrls.forEach((url) => URL.revokeObjectURL(url));
    stopWaiting?.();
  }
  clearPrint = cleanup;
  try {
    for (const image of images.values()) {
      image.name = URL.createObjectURL(
        new Blob([new Uint8Array(image.bytes)], { type: image.type }),
      );
      objectUrls.push(image.name);
    }
    for (const source of collectionContent(sources, images, true)) {
      const article = document.createElement('article');
      article.id = source.id;
      article.lang = source.details.language || main.lang;
      const entry = document.createElement('li');
      const link = document.createElement('a');
      link.href = '#' + article.id;
      link.textContent = source.details.title;
      entry.appendChild(link);
      contents.append(entry);
      const h = document.createElement('h1');
      h.textContent = source.details.title;
      const meta = document.createElement('p');
      meta.textContent = [source.details.author, source.details.publishedAt.slice(0, 10)]
        .filter(Boolean)
        .join(' · ');
      article.append(h, meta);
      const content = document.createElement('div');
      content.innerHTML = source.xhtml;
      article.append(content);
      if (!source.details.private) {
        const original = document.createElement('a');
        original.href = source.details.canonicalUrl;
        original.textContent = original.href;
        article.append(original);
      }
      main.append(article);
    }
    document.body.append(main);
    // Image decoding itself cannot be aborted. Release private previews and
    // stop waiting on cancellation, even if a decoder never settles.
    signal.addEventListener('abort', cleanup, { once: true });
    const interrupted = new Promise<void>((resolve) => { stopWaiting = resolve; });
    const decoded = Promise.all(
      Array.from(main.querySelectorAll('img'), (image) => image.decode?.().catch(() => {})),
    );
    await Promise.race([decoded, interrupted]);
    stopWaiting = undefined;
    signal.throwIfAborted();
    if (clearPrint !== cleanup) throw new Error('Print selection replaced');
    window.addEventListener('afterprint', cleanup, { once: true });
    timer = window.setTimeout(cleanup, 120000);
    window.print();
    return skipped;
  } catch (error) {
    cleanup();
    throw error;
  }
}

export async function exportCollection(options: {
  items: ExportItem[];
  site: ExportSite;
  english: boolean;
  format: 'pdf' | 'epub';
  signal: AbortSignal;
  load?: LoadChapter;
  image?: LoadImage;
  progress: (count: number) => void;
}) {
  const { items, site, english, format, load, signal, progress, image } = options;
  if (!items.length) throw new Error('请至少选择一篇文章');
  const sources: BookSource[] = [];
  let bytes = 0,
    done = 0,
    index = 0;
  async function worker() {
    while (index < items.length) {
      signal.throwIfAborted();
      const i = index++;
      let item = items[i];
      let article: HTMLElement;
      let readerOrigin: string | undefined;
      if (load) {
        const result = await load(item, signal);
        signal.throwIfAborted();
        assertSelected(item, result.item);
        item = result.item;
        readerOrigin = result.readerOrigin;
        const template = document.createElement('template');
        template.innerHTML = result.html;
        article = template.content.ownerDocument.createElement('div');
        article.append(template.content);
      } else article = await staticChapter(item, signal);
      signal.throwIfAborted();
      bytes += article.innerHTML.length * 2;
      if (bytes > 48 * 1024 * 1024) throw new RangeError('Collection too large');
      const lang = articleLocale(site.i18n, item.slug);
      const identity = readerIdentity(site, lang);
      const details: BookDetails = {
        title: item.title,
        publishedAt: item.publishedAt,
        author: identity.author,
        canonicalUrl: new URL(buildCanonicalArticlePath(item.slug), site.origin || readerOrigin || location.origin).href,
        readerOrigin,
        language: lang,
        private: item.private,
      };
      sources[i] = { details, article };
      progress(++done);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
  signal.throwIfAborted();
  const identity = readerIdentity(site, english ? 'en' : 'zh-CN');
  const details: BookDetails = {
    title: identity.title + (english ? ' · Selected posts' : ' · 文章合订本'),
    canonicalUrl: 'urn:uuid:' + collectionId(),
    author: identity.author,
    publishedAt: new Date().toISOString(),
    language: english ? 'en' : 'zh-CN',
  };
  return format === 'epub'
    ? downloadCollection(details, sources, image, signal)
    : printCollection(details, sources, image, signal);
}
