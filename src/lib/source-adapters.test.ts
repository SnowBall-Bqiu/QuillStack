import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFriendLinks, loadSiteSettings } from './content-config';
import { cmsMarkdown } from './source-media';
import { createContentReader } from './data';
import { cmsContentSource, jsonContentSource, publicBundle } from './source-adapters';

async function sample() {
  const [settings, friends] = await Promise.all([loadSiteSettings(), loadFriendLinks()]);
  const article = {
    title: 'Test',
    id: 'one',
    slug: 'first',
    publishedAt: '2020-05-14T00:00:00Z',
    excerpt: '...',
    tags: ['read'],
    content: '![cover](/images/cover.jpg)',
    imageUrl: '/images/cover.jpg',
    hidden: 'private-field',
  };
  settings.i18n = { enabled: true, posts: [{ zh: 'first', en: 'draft' }] };
  return {
    version: 1,
    settings,
    friends,
    articles: [
      article,
      { ...article, id: 'two', slug: 'draft', draft: true, content: 'private-body' },
    ],
    pages: [{ ...article, slug: 'guide', content: '独立页' }],
    about: '简介',
  };
}

test('public bundles omit private rows, unpublished translations, paths and extension fields', async () => {
  const input = await sample();
  const source = jsonContentSource(input);
  const out = await publicBundle(source);
  assert.equal(out.articles.length, 1);
  assert.equal(out.pages.length, 1);
  assert.deepEqual(out.settings.i18n?.posts, []);
  assert.doesNotMatch(JSON.stringify(out), /private-body|private-field|contentPath/);
  assert.deepEqual(await publicBundle(jsonContentSource(out)), out);
  const reader = createContentReader(source);
  const article = await reader.getArticle('one');
  assert.equal(article?.content, input.articles[0].content);
  assert.equal(await reader.getArticle('draft'), undefined);
  assert.equal(await reader.getAboutContent(), input.about);
  const edit = await reader.getArticles();
  edit[0].title = 'changed';
  assert.equal((await reader.getArticles())[0].title, 'Test');
  const conflict = { ...input, articles: [input.articles[0], input.articles[0]] };
  assert.throws(() => jsonContentSource(conflict));
  assert.throws(() =>
    jsonContentSource({ ...input, pages: [{ ...input.pages[0], id: '../../outside' }] }),
  );
});
test('live index handles date transitions, clock changes, current bodies and metadata revisions', async () => {
  const input = await sample();
  input.articles[0].publishedAt = '2026-01-01T00:00:00Z';
  let now = Date.parse(input.articles[0].publishedAt) - 1,
    version = 0,
    reads = 0;
  const source = jsonContentSource(input);
  const reader = createContentReader(
    {
      ...source,
      async revision() {
        return String(version);
      },
      async document() {
        reads++;
        return source.document();
      },
      async body() {
        return String(now);
      },
    },
    () => now,
  );
  assert.equal(await reader.getArticle('one'), undefined);
  assert.equal((await reader.getArticles()).length, 0);
  assert.equal(reads, 1);
  now++;
  assert.equal((await reader.getArticle('one'))?.content, String(now));
  now++;
  assert.equal((await reader.getArticle('first'))?.content, String(now));
  assert.equal(reads, 2);
  version++;
  await reader.getArticle('first');
  assert.equal(reads, 3);
  now -= 100;
  assert.equal(await reader.getArticle('one'), undefined);
});
test('CMS connector reads published routes only, rejects changes and keeps media on its origin', async () => {
  const { settings, friends, articles, pages, about } = await sample();
  const root = 'https://blog.example.org';
  const replies: Record<string, unknown> = {
    settings,
    friends,
    about: { content: about },
    archives: [articles[0]],
    pages,
    'articles/resolve?prefix=posts&key=first': articles[0],
    'pages/guide': pages[0],
  };
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    assert.ok(String(url).startsWith(root + '/api/public/'));
    const path = String(url).slice((root + '/api/public/').length);
    assert.ok(path in replies);
    return Response.json(replies[path]);
  };
  const source = await cmsContentSource(root, request);
  const data = await publicBundle(source);
  assert.equal(data.articles[0].imageUrl, root + '/images/cover.jpg');
  assert.equal(data.articles[0].content, '![cover](' + root + '/images/cover.jpg)');
  assert.equal(data.pages[0].slug, 'guide');
  replies['articles/resolve?prefix=posts&key=first'] = articles[1];
  await assert.rejects(cmsContentSource(root, request), /版本变化/);
  await assert.rejects(cmsContentSource('https://user:password@example.org', request));
});

test('public exports abort if metadata or a body changes during the read', async () => {
  const source = jsonContentSource(await sample());
  let generation = 1;
  await assert.rejects(
    publicBundle({
      ...source,
      async exportRevision() {
        return String(++generation);
      },
    }),
    /数据已更新/,
  );
  const { settings, friends, articles, pages, about } = await sample();
  const replies: Record<string, unknown> = {
    settings,
    friends,
    about: { content: about },
    archives: [articles[0]],
    pages,
    'articles/resolve?prefix=posts&key=first': articles[0],
    'pages/guide': pages[0],
  };
  const request: typeof fetch = async (url) => {
    const path = String(url).split('/api/public/')[1];
    return Response.json(replies[path], {
      headers: { 'x-quillstack-snapshot': String(generation++) },
    });
  };
  await assert.rejects(cmsContentSource('https://site.example.org', request), /CMS 内容已更新/);
});
test('CMS snapshot media rewrite preserves code, whitespace, remote images and non-media links', () => {
  const root = 'https://site.example.org';
  const raw = [
    '~~~md',
    '![demo](/images/demo.png)',
    '@[audio](/files/example.wav)',
    '~~~',
    '',
    '示例 `[test](/files/hello.pdf)` [test](/files/hello.pdf)',
    '',
    '![demo](/images/demo.png) [站内](/posts/with.png) ![外链](https://cdn.example.org/a.png)',
    '',
    '@[audio](../files/sample.wav "标题")',
    '',
    '<img src="/uploads/cover.jpg" alt="a">',
    '',
    '> ![quote](/media/cover.jpg)',
    '',
    '[abc]: </files/readme.pdf> "test"',
    '',
    '    ![code](/images/demo.png)',
    '',
    '[引用][abc]',
  ];
  const expected = raw.slice();
  expected[5] = '示例 `[test](/files/hello.pdf)` [test](' + root + '/files/hello.pdf)';
  expected[7] = expected[7].replace('/images', root + '/images');
  expected[9] = expected[9].replace('..', root);
  for (const i of [11, 13, 15]) expected[i] = expected[i].replace('/', root + '/');
  for (const eol of ['\n', '\r\n']) {
    assert.equal(cmsMarkdown(raw.join(eol), root), expected.join(eol));
  }
});

test('CMS export keeps nested links, quoted image paths and responsive sources usable', () => {
  const root = 'https://site.example.org';
  const marked = [
    '[![photo](~/media/image(1).png)](~/files/guide.pdf)',
    '[example `[test](/files/example.pdf)`](~/files/real.pdf)',
    '![photo](<~/media/测试 隔离.png>)',
    '[ref]: <~/media/测试 隔离.png> "标题"',
    '[image][ref]',
    '<picture><!-- <img src="/images/ignored.jpg"> -->' +
      '<source srcset=" ~/images/1.png 1x, ~/images/2.png 2x">' +
      '<img src="~/media/测试 隔离.png" alt="quoted > caption"></picture>',
    '<div><code><img src="/images/ignored.png"></code><img src="~/images/real.png"></div>',
    '<video poster="~/media/海 报.png" src="~/files/video.mp4"></video>',
  ].join('\r\n\r\n');
  const source = marked.replaceAll('~', '');
  const expected = marked.replaceAll('~', root);
  assert.equal(cmsMarkdown(source, root), expected);
  assert.equal(cmsMarkdown(expected, root), expected);
});

test('old public settings retain explicit analytics choices and omit private service fields', async () => {
  const input = await sample();
  const { articleRoutes: _routes, ...old } = input.settings;
  const readerServices = {
    umamiEnabled: false,
    umamiWebsiteId: '45fab172-9621-4c6b-9059-9464673a3af2',
    umamiScriptUrl: '/proxy/script.js',
    umamiHostUrl: '/proxy/api',
    umamiDomains: 'example.org,blog.example.org',
    umamiTag: 'archive',
    umamiEvents: true,
  };
  const settings = {
    ...old,
    seo: { siteUrl: 'https://public.example.org/' },
    header: { ...old.header, heroImageUrl: '/images/hero.jpg', secret: 'private-value' },
    readerServices: { ...readerServices, umamiApiKey: 'private-value' },
  };
  const result = await publicBundle(jsonContentSource({ ...input, settings }));
  assert.deepEqual(result.settings.articleRoutes, { postsId: false, postId: false, postSlug: false });
  assert.equal(result.settings.seo?.fallbackOgImage, '/images/hero.jpg');
  assert.deepEqual(result.settings.readerServices, readerServices);
  assert.doesNotMatch(JSON.stringify(result), /private-value|umamiApiKey/);
  assert.throws(() => jsonContentSource({
    ...input,
    settings: { ...settings, readerServices: { ...readerServices, umamiScriptUrl: '//untrusted.test' } },
  }));
});

test('CMS fallback settings distinguish canonical, media and analytics origins', async () => {
  const { settings, friends } = await sample();
  const media = 'https://api.example.org';
  const service = {
    umamiEnabled: true,
    umamiWebsiteId: '45fab172-9621-4c6b-9059-9464673a3af2',
    umamiScriptUrl: '/metrics/u.js',
    umamiHostUrl: 'https://count.example.org',
  };
  for (const siteUrl of ['https://public.example.org', undefined]) {
    const replies: Record<string, unknown> = {
      settings: {
        ...settings,
        header: { ...settings.header, heroImageUrl: '/images/header.jpg' },
        navigation: [{ id: 'help', label: 'Help', items: [
          { id: 'doc', label: 'Docs', href: '../files/guide.pdf?download=1' },
          { id: 'article', label: 'Article', href: '/posts/photo.png' },
        ] }],
        footer: {
          ...settings.footer,
          brandHref: '/images/brand.png',
          rssHref: '/rss.xml',
          linkSections: [{ id: 'media', title: 'Media', links: [
            { id: 'link', label: 'Sample', href: '/uploads/sample.mp3' },
          ] }],
        },
        seo: siteUrl ? { siteUrl } : undefined,
        readerServices: service,
      },
      friends,
      about: { content: '![image](/files/sample.jpg)' },
      archives: [],
      pages: [],
    };
    const request: typeof fetch = async (url) =>
      Response.json(replies[String(url).split('/api/public/')[1]]);
    const out = await publicBundle(await cmsContentSource(media, request));
    assert.equal(out.settings.seo?.siteUrl, siteUrl ?? media);
    assert.equal(out.settings.seo?.fallbackOgImage, media + '/images/header.jpg');
    assert.equal(out.settings.navigation[0].items?.[0].href, media + '/files/guide.pdf?download=1');
    assert.equal(out.settings.navigation[0].items?.[1].href, '/posts/photo.png');
    assert.equal(out.settings.footer.brandHref, media + '/images/brand.png');
    assert.equal(out.settings.footer.rssHref, '/rss.xml');
    assert.equal(out.settings.footer.linkSections[0].links[0].href, media + '/uploads/sample.mp3');
    assert.equal(out.about, '![image](' + media + '/files/sample.jpg)');
    assert.deepEqual(out.settings.readerServices, service);
  }
});

test('public output rejects embedded credentials without including them in errors', async () => {
  const input = await sample();
  const secret = 'https://owner:private-value@cdn.example.org/cover.png';
  const bad = [
    { ...input, settings: { ...input.settings, header: { ...input.settings.header, avatarUrl: secret } } },
    { ...input, settings: { ...input.settings, navigation: [{ id: 'item', label: 'example', href: secret }] } },
    { ...input, articles: [{ ...input.articles[0], imageUrl: secret }] },
    { ...input, friends: { ...input.friends, links: [
      { id: 'friend', name: 'friend', description: '', avatar: '/images/ok.png', url: secret },
    ] } },
  ];
  for (const row of bad) {
    await assert.rejects(publicBundle(jsonContentSource(row)), (error: Error) => {
      assert.match(error.message, /公开地址/);
      assert.doesNotMatch(error.message, /owner|private-value/);
      return true;
    });
  }
  input.articles[1].imageUrl = secret;
  assert.equal((await publicBundle(jsonContentSource(input))).articles.length, 1);
});

test('media conversion preserves nested definitions, subtitles, URL commas and source spacing', () => {
  const root = 'https://media.example.org';
  const text = [
    '> [doc]: ~/files/report.pdf\n> [file][doc]',
    '- [photo]: <~/images/image 1.png>\n  ![cover][photo]',
    '<video poster="  ~/files/cover.png "><track src="~/files/movie.vtt"></video>',
    '<a href=" ~/files/readme.pdf ">download</a>',
    '<img srcset="~/files/a.jpg?crop=1,/files/raw 1x,~/files/b.jpg 2x">',
    '<img srcset="https://other.example/p?path=,/files/example, ~/images/other.jpg">',
    '<pre><code><track src="/files/skip.vtt"></code></pre>',
    '    [demo]: /files/skip.pdf',
    '> ~~~md\n> [example]: /files/demo.pdf\n> ~~~',
    '- ~~~md\n  [example]: /files/demo.pdf\n  ~~~',
    '> <!--\n> [test]: /files/sample.pdf\n> -->',
    '> [f]: ~/files/data.pdf\n>\n> ~~~\n> [f]: /files/example.pdf\n> ~~~\n>\n> [read][f]',
    '> ~~~md\n> ![photo](/uploads/a.png)\n> ~~~\n> ![photo](~/uploads/a.png)',
  ].join('\n\n').replaceAll('\n', '\r\n');
  const converted = cmsMarkdown(text.replaceAll('~/', '/'), root);
  assert.equal(converted, text.replaceAll('~/', root + '/'));
  assert.equal(cmsMarkdown(converted, root), converted);
});
