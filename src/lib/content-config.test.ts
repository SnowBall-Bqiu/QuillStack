import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadSiteDocument,
  loadSiteDocumentSync,
  loadSiteSettings,
  loadSiteSettingsSync,
  parseConfigSource,
  readConfigSync,
} from './content-config';
import { friendLinkSettingsSchema, seoSettingsSchema, siteDocSchema, siteSettingsSchema } from './types';

// Keep regression fixtures independent of a blog owner's personal content.
const settingsYaml = `
siteTitle: 示例站点
siteDescription: 站点描述
header:
  title: 示例
  bio: 文字
  heroImageUrl: "/header.jpg"
  heroImageHint: 封面
  avatarUrl: /avatar.png
  avatarHint: 作者
author: { name: 示例, avatarUrl: /avatar.png, avatarHint: 头像 }
navigation: [{ id: "1", label: 首页, href: / }]
categories: [{ id: tech, name: 技术, color: "#3b82f6" }]
pagination: { postsPerPage: 10 }
theme: { bodyFont: Sans, headlineFont: Sans }
footer:
  text: 示例
  brandName: 示例
  brandDescription: 站点
  madeIn: 示例
  socialLinks: []
  linkSections: []
  legalLinks: []
seo: { siteUrl: "https://example.com/", fallbackOgImage: /fallback.jpg, twitterHandle: "@demo" }
`;
const documentYaml = `
articles:
  - id: "1"
    slug: "quillstack-blog-info"
    title: 第一篇
    contentPath: "getting-started.md"
    publishedAt: "2024-08-02T12:00:00.000Z"
    excerpt: 示例
  - id: "2"
    slug: "admonitions-demo"
    title: 第二篇
    contentPath: "content/doc/中文文档.md"
    publishedAt: "2024-08-02T12:00:00+08:00"
    excerpt: 示例
`;
const friendsYaml = `
description: 友链
applyInfo:
  title: 申请
  description: 申请规则
  email: test@example.com
  agreement: |-
    ★ 君子协议：
    - 换行测试
    - 换行测试
    - 换行测试
links: []
`;

test('loads all YAML content configs with stable scalar types', () => {
  const settings = parseConfigSource('settings.yaml', settingsYaml, siteSettingsSchema);
  const siteDoc = parseConfigSource('sitedoc.yaml', documentYaml, siteDocSchema);
  const friends = parseConfigSource('friends.yaml', friendsYaml, friendLinkSettingsSchema);
  assert.equal(settings.seo?.siteUrl, 'https://example.com');
  assert.equal(settings.navigation[0].id, '1');
  assert.equal(settings.categories[0].color, '#3b82f6');
  assert.equal(settings.seo?.twitterHandle, '@demo');
  assert.deepEqual(settings.articleRoutes, {
    postsId: false,
    postSlug: false,
    postId: false,
  });
  assert.equal(siteDoc.articles[0].id, '1');
  assert.equal(siteDoc.articles[0].publishedAt, '2024-08-02T12:00:00.000Z');
  assert.equal(
    friends.applyInfo.agreement,
    '★ 君子协议：\n- 换行测试\n- 换行测试\n- 换行测试'
  );
});

test('sync and async settings loaders return equivalent data', async () => {
  assert.deepEqual(loadSiteSettingsSync(), await loadSiteSettings());
  assert.deepEqual(loadSiteDocumentSync(), await loadSiteDocument());
});

test('site addresses are root origins shared by Next metadata and generated feeds', () => {
  const parse = (siteUrl: string) => seoSettingsSchema.parse({ siteUrl, fallbackOgImage: '/fallback.jpg' });
  assert.equal(parse('https://BLOG.Example.ORG:443///').siteUrl, 'https://blog.example.org');
  assert.equal(parse('https://例子.测试/').siteUrl, 'https://xn--fsqu00a.xn--0zwm56d');
  assert.equal(parse('http://[::1]:9002/').siteUrl, 'http://[::1]:9002');
  for (const value of [
    'https://example.org/sub/..', 'https://example.org/%2e%2e', 'https://example.org/./',
    'https:////example.org', 'https://example.org ', 'https://example.org:',
    'https://@example.org', 'https://user:secret@example.org', 'https://example.org?q=x',
    'https://example.org/#section', 'http://example.org\\', 'ftp://example.org',
  ]) assert.throws(() => parse(value), value);
});

test('preserves unknown extension fields while validating known fields', () => {
  const source = settingsYaml
    .replace('header:\n', 'header:\n  customHeaderField: true\n')
    .concat('\ncustomRootField: true\n');

  const result = parseConfigSource('settings.yaml', source, siteSettingsSchema);

  assert.equal(result.customRootField, true);
  assert.equal(result.header.customHeaderField, true);
});

test('reports the config file and field path for known field errors', () => {
  const source = settingsYaml
    .replace('postsPerPage: 10', 'postsPerPage: many');

  assert.throws(
    () => parseConfigSource('settings.yaml', source, siteSettingsSchema),
    /配置校验失败 content\/settings\.yaml[\s\S]*pagination\.postsPerPage/
  );
});

test('rejects invalid article dates before generator scripts run', () => {
  const source = documentYaml
    .replace(/publishedAt: "[^"]+"/, 'publishedAt: "not-a-date"');

  assert.throws(
    () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
    /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.0\.publishedAt/
  );
});

test('rejects article content paths outside content or with a non-Markdown extension', () => {
  const baseSource = documentYaml;

  for (const invalidPath of ['../../outside.md', 'content/../outside.md', 'content/doc/file.txt']) {
    const source = baseSource.replace(
      'contentPath: "getting-started.md"',
      `contentPath: "${invalidPath}"`
    );

    assert.throws(
      () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
      /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.0\.contentPath[\s\S]*contentPath/
    );
  }
});

test('reserves the public about page for all publication states, including Windows paths', () => {
  for (const [path, state] of [
    ['content/about.md', 'draft: false'],
    ['content/ABOUT.MD', 'draft: true'],
    ['Content\\About.md', 'status: draft'],
    [' content\\aBoUt.Md ', 'status: scheduled'],
  ]) {
    const source = documentYaml.replace(
      'contentPath: "getting-started.md"',
      `contentPath: ${JSON.stringify(path)}\n    ${state}`
    );
    assert.throws(
      () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
      /articles\.0\.contentPath[\s\S]*关于页专属文件 content\/about\.md/
    );
  }
  const legacy = documentYaml.replace('getting-started.md', 'about.md');
  assert.equal(parseConfigSource('sitedoc.yaml', legacy, siteDocSchema).articles[0].contentPath, 'about.md');
});

test('rejects article IDs and slugs that collide across articles', () => {
  const source = documentYaml
    .replace('slug: "admonitions-demo"', 'slug: "1"');

  assert.throws(
    () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
    /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.1\.slug[\s\S]*文章路由标识/
  );
});

test('rejects article IDs and slugs that are not portable URL path segments', () => {
  const baseSource = documentYaml;
  const fields = [
    { field: 'id', currentValue: '1' },
    { field: 'slug', currentValue: 'quillstack-blog-info' },
  ] as const;

  for (const { field, currentValue } of fields) {
    for (const invalidIdentifier of [
      '',
      'bad/path',
      'bad\\path',
      'bad?query',
      'bad#fragment',
      'bad%2Fpath',
      'bad space',
      'bad&xml',
      '.',
      '..',
      'bad.',
      'CON',
      'com1.txt',
    ]) {
      const source = baseSource.replace(
        `${field}: "${currentValue}"`,
        `${field}: ${JSON.stringify(invalidIdentifier)}`
      );

      assert.throws(
        () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
        new RegExp(
          `配置校验失败 content/sitedoc\\.yaml[\\s\\S]*articles\\.0\\.${field}[\\s\\S]*文章路由标识`
        )
      );
    }
  }
});

test('accepts Unicode route segments and an ID matching its own slug', () => {
  const unicodeSource = documentYaml
    .replace('slug: "quillstack-blog-info"', 'slug: "中文-文章"');
  const matchingSource = documentYaml
    .replace('slug: "quillstack-blog-info"', 'slug: "1"');

  assert.equal(parseConfigSource('sitedoc.yaml', unicodeSource, siteDocSchema).articles[0].slug, '中文-文章');
  assert.equal(parseConfigSource('sitedoc.yaml', matchingSource, siteDocSchema).articles[0].slug, '1');
});

test('rejects article route collisions that differ only by case', () => {
  const source = documentYaml
    .replace('slug: "admonitions-demo"', 'slug: "QUILLSTACK-BLOG-INFO"');

  assert.throws(
    () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
    /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.1\.slug[\s\S]*文章路由标识/
  );
});

test('accepts root-relative images and rejects invalid image sources', () => {
  const source = settingsYaml;
  const rootRelative = source.replace(
    /heroImageUrl: ".*"/,
    'heroImageUrl: "/images/hero.jpg"'
  );
  const invalid = source.replace(
    /heroImageUrl: ".*"/,
    'heroImageUrl: "not-a-url"'
  );

  assert.equal(
    parseConfigSource('settings.yaml', rootRelative, siteSettingsSchema).header.heroImageUrl,
    '/images/hero.jpg'
  );
  assert.throws(
    () => parseConfigSource('settings.yaml', invalid, siteSettingsSchema),
    /配置校验失败 content\/settings\.yaml[\s\S]*header\.heroImageUrl/
  );
});

test('reports the config file for YAML syntax errors', () => {
  assert.throws(
    () => parseConfigSource('friends.yaml', 'links:\n  - id: [broken\n', friendLinkSettingsSchema),
    /无法解析 content\/friends\.yaml/
  );
});

test('reports the config file when a YAML file is missing', () => {
  assert.throws(
    () => readConfigSync('missing.yaml', siteSettingsSchema),
    /无法读取 content\/missing\.yaml/
  );
});
