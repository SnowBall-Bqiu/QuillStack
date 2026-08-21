import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { z } from 'zod';
import {
  loadFriendLinks,
  loadSiteDocument,
  loadSiteDocumentSync,
  loadSiteSettings,
  loadSiteSettingsSync,
  parseConfigSource,
  readConfigSync,
} from './content-config';
import { siteDocSchema, siteSettingsSchema } from './types';

test('loads all YAML content configs with stable scalar types', async () => {
  const [settings, siteDoc, friends] = await Promise.all([
    loadSiteSettings(),
    loadSiteDocument(),
    loadFriendLinks(),
  ]);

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

test('preserves unknown extension fields while validating known fields', () => {
  const source = readFileSync('content/settings.yaml', 'utf8')
    .replace('header:\n', 'header:\n  customHeaderField: true\n')
    .concat('\ncustomRootField: true\n');

  const result = parseConfigSource('settings.yaml', source, siteSettingsSchema);

  assert.equal(result.customRootField, true);
  assert.equal(result.header.customHeaderField, true);
});

test('reports the config file and field path for known field errors', () => {
  const source = readFileSync('content/settings.yaml', 'utf8')
    .replace('postsPerPage: 10', 'postsPerPage: many');

  assert.throws(
    () => parseConfigSource('settings.yaml', source, siteSettingsSchema),
    /配置校验失败 content\/settings\.yaml[\s\S]*pagination\.postsPerPage/
  );
});

test('rejects invalid article dates before generator scripts run', () => {
  const source = readFileSync('content/sitedoc.yaml', 'utf8')
    .replace(/publishedAt: "[^"]+"/, 'publishedAt: "not-a-date"');

  assert.throws(
    () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
    /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.0\.publishedAt/
  );
});

test('rejects article content paths outside content or with a non-Markdown extension', () => {
  const baseSource = readFileSync('content/sitedoc.yaml', 'utf8');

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

test('rejects article IDs and slugs that collide across articles', () => {
  const source = readFileSync('content/sitedoc.yaml', 'utf8')
    .replace('slug: "admonitions-demo"', 'slug: "1"');

  assert.throws(
    () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
    /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.1\.slug[\s\S]*文章路由标识/
  );
});

test('rejects article IDs and slugs that are not portable URL path segments', () => {
  const baseSource = readFileSync('content/sitedoc.yaml', 'utf8');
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
  const unicodeSource = readFileSync('content/sitedoc.yaml', 'utf8')
    .replace('slug: "quillstack-blog-info"', 'slug: "中文-文章"');
  const matchingSource = readFileSync('content/sitedoc.yaml', 'utf8')
    .replace('slug: "quillstack-blog-info"', 'slug: "1"');

  assert.equal(parseConfigSource('sitedoc.yaml', unicodeSource, siteDocSchema).articles[0].slug, '中文-文章');
  assert.equal(parseConfigSource('sitedoc.yaml', matchingSource, siteDocSchema).articles[0].slug, '1');
});

test('rejects article route collisions that differ only by case', () => {
  const source = readFileSync('content/sitedoc.yaml', 'utf8')
    .replace('slug: "admonitions-demo"', 'slug: "QUILLSTACK-BLOG-INFO"');

  assert.throws(
    () => parseConfigSource('sitedoc.yaml', source, siteDocSchema),
    /配置校验失败 content\/sitedoc\.yaml[\s\S]*articles\.1\.slug[\s\S]*文章路由标识/
  );
});

test('accepts root-relative images and rejects invalid image sources', () => {
  const source = readFileSync('content/settings.yaml', 'utf8');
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
    () => parseConfigSource('friends.yaml', 'links:\n  - id: [broken\n', z.object({}).passthrough()),
    /无法解析 content\/friends\.yaml/
  );
});

test('reports the config file when a YAML file is missing', () => {
  assert.throws(
    () => readConfigSync('missing.yaml', z.object({}).passthrough()),
    /无法读取 content\/missing\.yaml/
  );
});

test('YAML files are the source of configuration data', () => {
  assert.match(readFileSync('content/settings.yaml', 'utf8'), /^siteTitle:/m);
  assert.match(readFileSync('content/sitedoc.yaml', 'utf8'), /^articles:/m);
  assert.match(readFileSync('content/friends.yaml', 'utf8'), /^links:/m);
});
