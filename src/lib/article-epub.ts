import { strToU8, zipSync, type Zippable } from 'fflate';

export interface BookDetails {
  title: string;
  author?: string;
  canonicalUrl: string;
  readerOrigin?: string;
  publishedAt: string;
  language?: 'zh-CN' | 'en';
  private?: boolean;
}

export type Illustration = { name: string; type: string; bytes: Uint8Array };
const xml = (value: string) => value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const namespace = 'http://www.w3.org/1999/xhtml';
const stylesheet = 'body{line-height:1.7;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{border-collapse:collapse}th,td{padding:.3em;border:1px solid}';

export type Section = { id: string; title: string; level: number };

function outline(sections: Section[], filename:string) {
  type Branch = Section & { children: Branch[] };
  const tree: Branch[] = [], stack: Branch[] = [];
  for (const section of sections) {
    const item: Branch = { ...section, children: [] };
    while (stack.length && stack[stack.length - 1].level >= item.level) stack.pop();
    (stack.at(-1)?.children || tree).push(item);
    stack.push(item);
  }
  function list(items: Branch[]): string {
    return items.length ? '<ol>' + items.map(item =>
      '<li><a href="' + filename + '#' + xml(encodeURIComponent(item.id)) + '">' + xml(item.title) +
      '</a>' + list(item.children) + '</li>').join('') + '</ol>' : '';
  }
  return list(tree);
}

export type BookChapter = {details:BookDetails; xhtml:string; sections:Section[]};
export type BookSource = {details:BookDetails; article:HTMLElement};

function chapterId(index: number, count: number) {
  return count === 1 ? 'article' : 'chapter-' + (index + 1);
}

// The mimetype record is first and stored verbatim, as required by EPUB 3.
export function buildBook(details: BookDetails, xhtml: string, pictures: Illustration[] = [], sections: Section[] = []) {
  return buildCollection(details,[{details,xhtml,sections}],pictures);
}

export function buildCollection(details:BookDetails, chapters:BookChapter[], pictures:Illustration[] = []) {
  if (!chapters.length) throw new Error('请至少选择一篇文章');
  const entries = chapters.map(({details:chapter,xhtml,sections},index)=>{
    const id=chapterId(index, chapters.length);
    const filename=id+'.xhtml';
    const name=xml(chapter.title);
    const lang=chapter.language==='en'?'en':'zh-CN';
    const original=xml(chapter.canonicalUrl);
    const body='<html xmlns="'+namespace+'" xml:lang="'+lang+'"><head><title>'+name+'</title><style>'+
      stylesheet+'</style></head><body><h1>'+name+'</h1><p>'+
      (chapter.author ? xml(chapter.author)+' · ':'')+xml(chapter.publishedAt.slice(0,10))+'</p>'+xhtml+
      (chapter.private?'':'<p><a href="'+original+'">'+(lang==='en'?'Read online':'阅读原文')+'</a></p>')+'</body></html>';
    return {id,filename,body,nav:'<li><a href="'+filename+'">'+name+'</a>'+outline(sections,filename)+'</li>'};
  });
  const language = details.language === 'en' ? 'en' : 'zh-CN';
  const contents = language === 'en' ? 'Contents' : '目录';
  const title = xml(details.title);
  const creator = details.author ? '<dc:creator>' + xml(details.author) + '</dc:creator>' : '';
  const url = xml(details.canonicalUrl);
  const date = xml(details.publishedAt.slice(0, 10));
  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">' +
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">' + url + '</dc:identifier>' +
      '<dc:title>' + title + '</dc:title>' + creator + '<dc:language>' + language + '</dc:language><dc:date>' + date +
      '</dc:date><meta property="dcterms:modified">' + new Date().toISOString().slice(0, 19) + 'Z</meta></metadata>' +
      '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
      entries.map(item=>'<item id="'+item.id+'" href="'+item.filename+'" media-type="application/xhtml+xml"/>').join('') +
      pictures.map((p,i) => '<item id="img' + i + '" href="' + p.name + '" media-type="' + p.type + '"/>').join('') +
      '</manifest><spine>'+entries.map(item=>'<itemref idref="'+item.id+'"/>').join('')+'</spine></package>'),
    'nav.xhtml': strToU8('<html xmlns="' + namespace + '" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="' + language + '"><head><title>' + contents + '</title></head><body>' +
      '<nav epub:type="toc"><h1>'+contents+'</h1><ol>'+entries.map(item=>item.nav).join('')+'</ol></nav></body></html>'),
  };
  for (const entry of entries) files[entry.filename]=strToU8(entry.body);
  for (const picture of pictures) files[picture.name] = [picture.bytes, { level: 0 }];
  return zipSync(files);
}

function absolute(src: string | null, base: string) {
  if (!src) return '';
  try {
    const url = new URL(src, base);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* broken link */ }
  return '';
}

const allowed = new Set('p h1 h2 h3 h4 h5 h6 strong b em i s del sub sup blockquote ul ol li table caption thead tbody tr th td tfoot dl dt dd pre code div figure figcaption'.split(' '));

const skip = 'script,style,button,input,iframe,form,object,embed,template,.article-code-bar,.article-image-status,.code-lines,[hidden],audio,video';

// Resolve relative paths as the article would, even when the selection was
// made on /archives or in /admin. Keep the preview origin for local files.
function chapterBase(details: BookDetails) {
  const preview = details.readerOrigin || document.baseURI;
  const canonical = absolute(details.canonicalUrl, preview);
  if (!canonical) return preview;
  const base = new URL(preview);
  base.pathname = new URL(canonical).pathname;
  base.search = base.hash = '';
  return base.href;
}

type Destination = { ids: ReadonlySet<string>; link: string; fragment: string };

export function bookLink(raw: string | null, base: string, ids: ReadonlySet<string>,
  destinations?: ReadonlyMap<string, Destination>, prefix = '') {
  const dest = absolute(raw, base);
  if (!dest) return '';
  const url = new URL(dest);
  const hash = url.hash;
  url.hash = '';
  const chapter = destinations?.get(url.href);
  if (!hash) return chapter?.link || dest;
  const target = raw?.startsWith('#') || url.href === absolute(base.split('#')[0], base)
    ? { ids, fragment: '#' + prefix } : chapter;
  if (target) {
    try {
      const id = decodeURIComponent(hash.slice(1));
      if (target.ids.has(id)) return target.fragment + encodeURIComponent(id);
    } catch { /* An authored ID may contain a literal percent sign. */ }
    const literal = raw?.slice(raw.indexOf('#') + 1);
    if (literal && target.ids.has(literal)) return target.fragment + encodeURIComponent(literal);
  }
  return dest;
}

// Collect destinations first, so forward links can target later sections. Preserve
// the first occurrence of an ID and never carry page controls or event handlers.
function chapterAnchors(article: HTMLElement) {
  const ids = new Set<string>();
  const anchors = new Map<HTMLElement, string>();
  const sections: Section[] = [];
  const nodes = article.querySelectorAll<HTMLElement>('[id],h1,h2,h3,h4,h5,h6');
  // A detached chapter is not indexed by ownerDocument.getElementById.
  const reserved = new Set(Array.from(nodes, node => node.id));
  for (const node of nodes) {
    if (!(node instanceof HTMLElement) || node.closest(skip)) continue;
    const heading = /^h[1-6]$/.test(node.localName);
    let id = node.id;
    if (!id || /[\s\u0000-\u001F\u007F]/u.test(id) || ids.has(id)) {
      if (!heading) continue;
      id = 'section-' + (sections.length + 1);
      while (ids.has(id) || reserved.has(id)) id += '-';
    }
    ids.add(id);
    anchors.set(node, id);
    if (heading) {
      const copy = node.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(skip).forEach(control => control.remove());
      copy.querySelectorAll('img').forEach(image => image.replaceWith(image.alt));
      const title = copy.textContent?.trim();
      if (title) sections.push({ id, title, level: Number(node.localName[1]) });
    }
  }
  return { ids, anchors, sections };
}

// Index every selected chapter before resolving links in the first one.
// EPUB uses a separate file per chapter. Print uses unique IDs in one DOM.
export function collectionContent(sources: BookSource[], images: Map<string, Illustration>, print = false) {
  const destinations = new Map<string, Destination>();
  const chapters = sources.map(({ article, details }, index) => {
    const id = print ? 'qs-volume-' + index : chapterId(index, sources.length);
    const link = print ? '#' + id : id + '.xhtml';
    const prefix = print ? id + '-' : '';
    const anchors = chapterAnchors(article);
    destinations.set(details.canonicalUrl, {
      ids: anchors.ids, link, fragment: print ? '#' + prefix : link + '#',
    });
    return { article, details, id, prefix, anchors };
  });
  return chapters.map(({ article, details, id, prefix, anchors }) => ({
    details, id, ...bookContent(article, images, details, prefix, destinations, anchors),
  }));
}

export function bookContent(article: HTMLElement, images: Map<string, Illustration>, details: BookDetails,
  prefix = '', destinations?: ReadonlyMap<string, Destination>, index = chapterAnchors(article)) {
  const { ids, anchors, sections } = index;
  const english = details.language === 'en';
  const base = chapterBase(details);
  function serialize(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return xml(node.textContent || '');
    if (!(node instanceof HTMLElement) || node.matches(skip)) return '';
    const tag = node.localName;
    const id = anchors.get(node);
    const attr = id ? ' id="' + xml(prefix+id) + '"' : '';
    const wrap = (text: string) => id ? '<span' + attr + '>' + text + '</span>' : text;
    if (node.matches('.qs-math[data-tex]')) {
      const tex=node.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? node.textContent ?? '';
      return wrap('<code>'+xml(tex)+'</code>');
    }
    if (tag === 'img') {
      const alt = xml(node.getAttribute('alt') || '');
      const raw = node.getAttribute('src');
      const src = absolute(raw, base);
      const picture = images.get(src);
      if (picture) return '<img' + attr + ' src="' + picture.name + '" alt="' + alt + '"/>';
      // Download from the preview host, but keep portable online links.
      const online = absolute(raw, details.canonicalUrl) || src;
      if (online && !node.closest('a')) return '<a' + attr + ' href="' + xml(online) + '">' + (alt || (english ? 'Open image' : '查看原图')) + '</a>';
      return wrap(alt || (english ? 'Image' : '图片'));
    }
    if (tag === 'br' || tag === 'hr') return '<' + tag + attr + '/>';
    const inner = Array.from(node.childNodes, serialize).join('');
    if (tag === 'a') {
      const dest = bookLink(node.getAttribute('href'), details.canonicalUrl, ids, destinations, prefix);
      return dest ? '<a' + attr + ' href="' + xml(dest) + '">' + inner + '</a>' : wrap(inner);
    }
    return allowed.has(tag) ? '<' + tag + attr + '>' + inner + '</' + tag + '>' : wrap(inner);
  }
  return { xhtml: serialize(article), sections };
}

const imageTypes: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif' };
const maxBytes = 24 * 1024 * 1024;

export async function downloadBook(details: BookDetails, article: HTMLElement) {
  return downloadCollection(details,[{details,article}]);
}

export type LoadImage = (url:string,signal:AbortSignal)=>Promise<Response>;
const remoteImage:LoadImage = (url,signal)=>fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal});

export async function prepareImages(sources:BookSource[], request:LoadImage=remoteImage, signal?:AbortSignal) {
  signal?.throwIfAborted();
  const images = new Map<string, Illustration>();
  const unique = new Set<string>();
  for (const { article, details } of sources) {
    const base = chapterBase(details);
    for (const pic of article.querySelectorAll('img')) {
      // Never request, let alone zip, a private image excluded by bookContent.
      if (pic.closest(skip) || pic.closest('.qs-math[data-tex]')) continue;
      const src = absolute(pic.getAttribute('src'), base);
      if (src) unique.add(src);
    }
  }
  const urls = [...unique];
  // Bound download time, memory and concurrency. Keep readable links when
  // remote hosts deny cross-origin access or use an unsupported image format.
  const controller = new AbortController();
  const limit = controller.signal;
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 10_000);
  signal?.addEventListener('abort', abort, { once: true });
  let used = 0;
  let index = 0;
  async function load() {
    while (!limit.aborted && index < Math.min(urls.length, 48) && used < maxBytes) {
      const src = urls[index++];
      try {
        const reply = await request(src,limit);
        const type = reply.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() || '';
        if (limit.aborted || !reply.ok || !reply.body || !Object.hasOwn(imageTypes, type) || Number(reply.headers.get('Content-Length')) > maxBytes - used) {
          void reply.body?.cancel().catch(() => {});
          continue;
        }
        const chunks = reply.body.getReader();
        const cancel = () => { void chunks.cancel().catch(() => {}); };
        limit.addEventListener('abort', cancel, { once: true });
        const parts: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const { value, done } = await chunks.read();
            if (limit.aborted) return;
            if (done) break;
            used += value.byteLength;
            if (used > maxBytes) { cancel(); return; }
            parts.push(value);
            size += value.byteLength;
          }
        } finally {
          limit.removeEventListener('abort', cancel);
          chunks.releaseLock();
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
        if (size) images.set(src, { name: 'image-' + images.size + '.' + imageTypes[type], type, bytes });
      } catch (error) {
        // The CMS loader throws when an authenticated media request loses
        // access. Do not deliver a draft after that. Plain external HTTP
        // failures still return a Response and keep the normal link fallback.
        if (error instanceof Error && 'status' in error && (error.status === 401 || error.status === 403)) {
          abort();
          throw error;
        }
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: 3 }, load));
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
  signal?.throwIfAborted();
  return {images,skipped:urls.length-images.size};
}

export async function downloadCollection(details:BookDetails,sources:BookSource[],request?:LoadImage,signal?:AbortSignal) {
  const {images,skipped} = await prepareImages(sources,request,signal);
  const chapters = collectionContent(sources, images);
  const bytes = buildCollection(details,chapters,Array.from(images.values()));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/epub+zip' }));
  link.download = (Array.from(details.title.replace(/[\\/:*?"<>|]/g, '_')).slice(0, 86).join('') || 'article') + '.epub';
  try {
    signal?.throwIfAborted();
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
  return skipped;
}
