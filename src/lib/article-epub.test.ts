import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { collectionId, exportCollection, type ExportItem } from './collection-export';
import { bookLink, buildBook, buildCollection, collectionContent, prepareImages, type BookSource } from './article-epub';
import { playerMarkdown } from './media-embed';

test('EPUB 3 keeps its first record uncompressed and escapes article metadata', () => {
  const bytes = buildBook({
    title:'Hello <测试>', author:'A & B', canonicalUrl:'https://example.org/posts/abc?x=1&y=2',
    publishedAt:'2026-12-01T00:00:00Z',
  }, '<p>正文</p>', [{name:'image-0.png',type:'image/png',bytes:new Uint8Array([1,2,3])}]);
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  assert.equal(header.getUint16(8,true),0);
  assert.equal(strFromU8(bytes.slice(30,38)),'mimetype');
  const archive = unzipSync(bytes);
  assert.equal(strFromU8(archive.mimetype),'application/epub+zip');
  assert.match(strFromU8(archive['META-INF/container.xml']),/full-path="book.opf"/);
  const opf = strFromU8(archive['book.opf']);
  assert.match(opf,/A &amp; B/);
  assert.match(opf,/image-0.png/);
  assert.match(strFromU8(archive['nav.xhtml']),/href="article.xhtml"/);
  const text = strFromU8(archive['article.xhtml']);
  assert.match(text,/Hello &lt;测试&gt;/);
  assert.match(text,/x=1&amp;y=2/);
  assert.match(text,/<p>正文<\/p>/);
});

test('EPUB preserves the original language, section hierarchy and offline links', () => {
  const canonicalUrl = 'https://reader.example/posts/intro';
  const files = unzipSync(buildBook({
    canonicalUrl, title:'Introduction', language:'en', author:'Alex', publishedAt:'2026-12-26T08:00:00Z',
  }, '<a href="#middle">Jump</a><h2 id="middle">Middle</h2><h3 id="分节">A &amp; B</h3>', [], [
    { title:'Middle', id:'middle', level:2 }, { title:'A & B', id:'分节', level:3 },
  ]));
  const opf = strFromU8(files['book.opf']);
  assert.match(opf, /<dc:language>en<\/dc:language>/);
  assert.match(opf, /<dc:creator>Alex<\/dc:creator>/);
  for (const file of ['nav.xhtml','article.xhtml']) assert.match(strFromU8(files[file]), /xml:lang="en"/);
  const nav = strFromU8(files['nav.xhtml']);
  assert.match(nav, /Contents/);
  assert.match(nav, /article\.xhtml#middle">Middle<\/a><ol>.*A &amp; B/);
  assert.ok(nav.includes('article.xhtml#' + encodeURIComponent('分节')));
  const ids = new Set(['middle','分节']);
  for (const link of ['#middle', canonicalUrl + '#middle', '/posts/intro#middle']) {
    assert.equal(bookLink(link, canonicalUrl, ids), '#middle');
  }
  assert.equal(bookLink('#分节', canonicalUrl, ids), '#' + encodeURIComponent('分节'));
  assert.equal(bookLink('#missing', canonicalUrl, ids), canonicalUrl + '#missing');
  assert.equal(bookLink('https://elsewhere.example/#middle', canonicalUrl, ids), 'https://elsewhere.example/#middle');
  assert.equal(bookLink('javascript:alert(1)', canonicalUrl, ids), '');
  ids.add('完成100%');
  for (const link of ['#完成100%', '#完成100%25', '/posts/intro#完成100%']) {
    assert.equal(bookLink(link, canonicalUrl, ids), '#' + encodeURIComponent('完成100%'));
  }
  assert.equal(bookLink('#unknown%', canonicalUrl, ids), canonicalUrl + '#unknown%');
});

function fixtureGlobal(t: TestContext, name: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  });
}

function previewChapter(t: TestContext, paths: string[]): BookSource {
  fixtureGlobal(t, 'document', { baseURI: 'https://preview.example/archives?view=compact' });
  const article = {
    querySelectorAll: () => paths.map(src => ({
      getAttribute: () => src,
      closest: (query: string) => src === 'hidden.png' && query.includes('[hidden]'),
    })),
  } as unknown as HTMLElement;
  return { article, details: {
    title: '测试', publishedAt: '2026-12-01', canonicalUrl: 'https://public.example/posts/example',
  } };
}

test('合订按章节路径读取图片，保持预览域名，跳过隐藏图片并去重', async t => {
  const chapter = previewChapter(t, [
    '图 1.png', '../media/b.png', '/media/b.png', 'hidden.png', 'https://cdn.example/a.png',
  ]);
  const calls: string[] = [];
  const {images, skipped} = await prepareImages([chapter,chapter], async url => {
    calls.push(url);
    return new Response('test', {headers:{'Content-Type':'image/png ; charset=binary'}});
  });
  assert.deepEqual(calls, [
    'https://preview.example/posts/%E5%9B%BE%201.png',
    'https://preview.example/media/b.png',
    'https://cdn.example/a.png',
  ]);
  assert.equal(images.size, 3);
  assert.equal(skipped, 0);
});

test('分域后台从读者站解析相对图，普通外站拒绝时允许保留链接，站主登录失效时终止', async t => {
  const chapter = previewChapter(t, ['image.png']);
  chapter.details.readerOrigin = 'https://reader.example';
  chapter.details.private = true;
  const calls: string[] = [];
  const { skipped } = await prepareImages([chapter], async url => {
    calls.push(url);
    return new Response(null, { status: 403 });
  });
  assert.deepEqual(calls, ['https://reader.example/posts/image.png']);
  assert.equal(skipped, 1);
  for (const status of [401, 403]) {
    const expired = Object.assign(new Error('授权失效'), { status });
    let cancelled = false;
    await assert.rejects(prepareImages([chapter], async (_, signal) => {
      signal.addEventListener('abort', () => { cancelled = true; });
      throw expired;
    }), /授权失效/);
    assert.ok(cancelled);
  }
});

test('合订取消时主动终止等待中的图像流并释放读取器', { timeout: 2000 }, async t => {
  const chapter = previewChapter(t, ['image.png']);
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    pull() { controller.abort(); },
    cancel() { cancelled = true; },
  }, {highWaterMark: 0});
  const request = async () => new Response(body, {headers:{'Content-Type':'image/png'}});
  await assert.rejects(prepareImages([chapter], request, controller.signal), { name:'AbortError' });
  assert.ok(cancelled && !body.locked);
});

test('同名锚点按所选章节顺序离线跳转，外站和未选目标保留原网址，图片回退不暴露预览地址', t => {
  class Element {
    nodeType = 1;
    constructor(readonly localName: string, readonly id = '', readonly url = '',
      readonly childNodes: Element[] = []) {}
    matches() { return false; }
    closest() { return null; }
    getAttribute(name: string) { return name === 'alt' ? '' : this.url; }
    querySelectorAll() { return this.childNodes.filter(node => node.id); }
  }
  fixtureGlobal(t, 'HTMLElement', Element);
  fixtureGlobal(t, 'Node', { TEXT_NODE: 3 });
  const { details } = previewChapter(t, []);
  const chapter = (slug: string, children: Element[]): BookSource => ({
    details: { ...details, canonicalUrl: 'https://public.example/posts/' + slug },
    article: new Element('div', '', '', [new Element('p', '节'), ...children]) as unknown as HTMLElement,
  });
  const sources = [
    chapter('second', [
      new Element('a', '', '#节'), new Element('a', '', 'first#节'),
      new Element('a', '', '/posts/first'), new Element('a', '', 'first#missing'),
      new Element('a', '', 'other'), new Element('a', '', 'https://cdn.example/posts/first#x'),
      new Element('img', '', '../files/example.webp'),
      new Element('img', '', 'https://api.example/assets/upload.webp'),
    ]),
    chapter('first', [new Element('a', '', '/posts/second#节')]),
  ];
  const id = encodeURIComponent('节');
  const epub = collectionContent(sources, new Map());
  const print = collectionContent(sources, new Map(), true);
  assert.ok(epub[0].xhtml.includes('href="#' + id + '"'));
  assert.ok(epub[0].xhtml.includes('href="chapter-2.xhtml#' + id + '"'));
  assert.ok(epub[1].xhtml.includes('href="chapter-1.xhtml#' + id + '"'));
  assert.ok(epub[0].xhtml.includes('href="chapter-2.xhtml"'));
  assert.ok(print[0].xhtml.includes('href="#qs-volume-0-' + id + '"'));
  assert.ok(print[0].xhtml.includes('href="#qs-volume-1-' + id + '"'));
  assert.ok(print[0].xhtml.includes('href="#qs-volume-1"'));
  assert.ok(print[1].xhtml.includes('id="qs-volume-1-节"'));
  for (const { xhtml } of [epub[0], print[0]]) {
    for (const dest of ['https://public.example/posts/first#missing', 'https://public.example/posts/other',
      'https://cdn.example/posts/first#x', 'https://public.example/files/example.webp',
      'https://api.example/assets/upload.webp']) assert.ok(xhtml.includes('href="' + dest + '"'));
    assert.doesNotMatch(xhtml, /preview\.example/);
  }
});

const selected = { slug: 'example', title: '原文', publishedAt: '2026-01-01T00:00:00Z' };
const request = {
  site: { siteTitle: '测试', siteDescription: '', origin: 'https://public.example',
    author: { name: '站主', avatarHint: '', avatarUrl: '/a.png' } },
  items: [selected], english: false, format: 'epub' as const,
  signal: new AbortController().signal, progress: () => assert.fail('不应完成'),
};

test('归档同名替换、时间变化、转私有和后台文章 ID 变化均中止合订', async () => {
  const changes: Partial<ExportItem>[] = [
    { title: '替换' }, { publishedAt: '2026-01-02T00:00:00Z' }, { publishedAt: 'invalid' },
    { private: true }, { slug: 'another' }, { id: 'other' },
  ];
  for (const change of changes) {
    await assert.rejects(exportCollection({
      ...request, items: [change.id ? { ...selected, id: 'original' } : selected],
      load: async () => ({ html: '<p>正文</p>', item: { ...selected, ...change } }),
    }), /Article changed/);
  }
});

test('同地址、同标题且同一发布时间的新文章也不能替换合订选择', async t => {
  fixtureGlobal(t, 'fetch', async () => new Response('<html></html>'));
  const content = {
    querySelector: () => ({
      id: 'reader-body-example', dataset: { articleId: 'replacement' }, querySelector: () => ({}),
    }),
    querySelectorAll: () => [],
  };
  fixtureGlobal(t, 'document', { createElement: () => ({ content }) });
  await assert.rejects(exportCollection({
    ...request, items: [{ ...selected, id: 'original' }],
  }), /Article changed/);
});

test('静态归档选择过期时核对文章自身的结构化数据，不混入同路径新正文', async t => {
  fixtureGlobal(t, 'fetch', async () => new Response('<html></html>'));
  const content = {
    querySelector: () => ({ id: 'reader-body-example', querySelector: () => ({}) }),
    querySelectorAll: () => [
      { textContent: JSON.stringify({ '@type': 'BreadcrumbList' }) },
      { textContent: JSON.stringify({ '@type': 'Article', headline: '新文章', datePublished: selected.publishedAt }) },
    ],
  };
  fixtureGlobal(t, 'document', { createElement: () => ({ content }) });
  await assert.rejects(exportCollection(request), /Article changed/);
});

test('音视频标题截断时保留完整的补充平面字符', () => {
  const title = '课'.repeat(119) + '🎧';
  assert.equal(playerMarkdown('/files/a.mp3','audio', title + '尾'), '\n@[audio](/files/a.mp3 "' + title + '")\n');
});

test('multi-chapter EPUB preserves order, isolated anchors and private chapters',()=>{
  const details = {canonicalUrl:'urn:uuid:fixture',title:'合订本',publishedAt:'2026-01-01T00:00:00Z'};
  const chapters = ['Second','First'].map((title,index)=>({
    details:{...details,canonicalUrl:'https://example.org/'+title,title,private:index===1},
    xhtml:'<h2 id="same">Title</h2>', sections:[{id:'same',title:'Title',level:2}],
  }));
  const files=unzipSync(buildCollection(details,chapters));
  const nav=strFromU8(files['nav.xhtml']);
  assert.ok(nav.indexOf('Second')<nav.indexOf('First'));
  for (const n of [1,2]) assert.ok(nav.includes('chapter-'+n+'.xhtml#same'));
  assert.match(strFromU8(files['book.opf']),/<spine><itemref idref="chapter-1"\/><itemref idref="chapter-2"\/>/);
  assert.match(strFromU8(files['chapter-1.xhtml']),/example.org\/Second/);
  assert.doesNotMatch(strFromU8(files['chapter-2.xhtml']),/example.org\/First/);
  assert.throws(()=>buildCollection(details,[]));
});

test('collection identifiers work without randomUUID on a LAN preview', ()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'crypto');
  const getRandomValues=crypto.getRandomValues.bind(crypto);
  try {
    Object.defineProperty(globalThis,'crypto',{configurable:true,value:{getRandomValues}});
    const first=collectionId();
    assert.match(first,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(collectionId(),first);
  } finally {
    Object.defineProperty(globalThis,'crypto',descriptor!);
  }
});
