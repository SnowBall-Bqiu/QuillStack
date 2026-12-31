import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { changePublication, preparePublication, withPublicationLock, writePublicationIndex } from './actions';
import { calculateReadingTime, countReadingUnits, defaultSlug, errorMessage } from './utils';
import { isPublished } from './publication';

const original = [
  '# 编辑批注',
  'custom: { imported: true }',
  'articles:',
  '  - id: "018"',
  '    slug: sample',
  '    title: 示范',
  '    draft: true # 备注',
  '    publishedAt: 2024-01-02T10:00:00Z',
  '    contentPath: content/018.md',
  '    excerpt: 测试',
  '    tags: [书籍, 书籍]',
  '    extension: { secret: retained }',
  'pages: []',
  '',
].join('\r\n');
const key = 'sample';
const status = 'published';

test('publish and schedule preserve annotations, extra fields, raw tag order and original dates', () => {
  const a = preparePublication(original, { key, status });
  assert.equal(isPublished(a.article), true);
  assert.equal(a.article.publishedAt, '2024-01-02T10:00:00Z');
  assert.match(a.next, /# 编辑批注\r\n/);
  assert.match(a.next, /# 备注/);
  const wanted = parse(original);
  Object.assign(wanted.articles[0], { status, draft: false });
  assert.deepEqual(parse(a.next), wanted);
  assert.equal(preparePublication(a.next, { key: '018', status }).next, a.next);
  const future = '2034-04-01T10:00:00+08:00';
  const instant = Date.parse(future) - 10_000;
  const b = preparePublication(a.next, { key, status: 'scheduled', at: future }, instant);
  assert.equal(isPublished(b.article, instant), false);
  assert.equal(isPublished(b.article, instant + 10_000), true);
  assert.equal(
    isPublished(preparePublication(b.next, { key, status }, instant).article, instant),
    true,
  );
  assert.equal(
    isPublished(preparePublication(a.next, { key, status: 'draft' }).article, instant),
    false,
  );
  for (const at of [undefined, '2026-12-31', '2020-10-30T00:00:00Z', '2036-10-30T01:00:00']) {
    assert.throws(() => preparePublication(original, { key, status: 'scheduled', at }, instant));
  }
  assert.throws(() => preparePublication(original, { key, status, page: true }));
  assert.throws(() => preparePublication(original, { key: 'unknown', status }));
});

test('state changes never overwrite a body, empty public draft or locked index', async (t) => {
  // Use the same canonical parent as the CLI, including Windows short TEMP paths.
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'qs-status-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'content', 'sitedoc.yaml'),
    body = path.join(dir, 'content', '018.md');
  await mkdir(path.dirname(file));
  await writeFile(file, original);
  for (const text of [undefined, '  ']) {
    if (text) await writeFile(body, text);
    await assert.rejects(changePublication({ key, status }, dir));
  }
  await writeFile(body, '正文原样');
  assert.equal((await changePublication({ key, status, dryRun: true }, dir)).written, false);
  await writeFile(file + '.publish-lock', 'held');
  assert.equal((await changePublication({ key, status, dryRun: true }, dir)).written, false);
  await assert.rejects(changePublication({ key, status }, dir));
  assert.equal(await readFile(file, 'utf8'), original);
  await rm(file + '.publish-lock');
  assert.equal((await changePublication({ key, status }, dir)).written, true);
  assert.equal(parse(await readFile(file, 'utf8')).articles[0].status, status);
  assert.equal(await readFile(body, 'utf8'), '正文原样');
  await assert.rejects(
    withPublicationLock(file, original, async () => assert.fail('stale content must not be written')),
    /索引已更新/,
  );
  assert.equal((await changePublication({ key, status: 'draft' }, dir)).written, true);
});

test('shared authoring helpers preserve reading-time conventions and normalized slugs', () => {
  assert.equal(defaultSlug(' --目录 / Hello! 2026 ', '1'), '目录-hello-2026');
  assert.equal(defaultSlug('---', '018'), '018');
  assert.deepEqual(countReadingUnits('你好 JS-map'), { chineseCount: 2, englishCount: 2 });
  assert.equal(calculateReadingTime(''), 0);
  assert.equal(calculateReadingTime('词'.repeat(400) + ' read'.repeat(200)), 2);
  assert.equal(errorMessage({ secret: 'x' }, '失败'), '失败');
});

test('staged writes detect a competing status change and preserve an external edit', async (t) => {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'qs-concurrent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const content = path.join(dir, 'content');
  const index = path.join(content, 'sitedoc.yaml');
  await mkdir(content);
  await writeFile(index, original);
  await writeFile(path.join(content, '018.md'), '只读正文');
  const next = preparePublication(original, { key, status }).next;
  const external = '# 另一位编辑的修改\n' + original;
  await assert.rejects(
    writePublicationIndex(index, original, next, async (commit) => {
      await assert.rejects(changePublication({ key, status }, dir), /索引已锁定/);
      assert.equal(await readFile(index, 'utf8'), original);
      await writeFile(index, external);
      await commit();
    }),
    /其他程序修改/,
  );
  assert.equal(await readFile(index, 'utf8'), external);
  assert.deepEqual((await readdir(content)).sort(), ['018.md', 'sitedoc.yaml']);
  assert.equal((await changePublication({ key, status }, dir)).written, true);
  assert.match(await readFile(index, 'utf8'), /另一位编辑的修改/);
});

test('standalone pages keep the article list and YAML aliases unchanged', () => {
  const page = original.replace('articles:', 'pages:').replace('pages: []', 'articles: []');
  const result = preparePublication(page, { key, status, page: true });
  const changed = parse(result.next);
  assert.deepEqual(changed.articles, []);
  assert.equal(changed.pages[0].status, status);
  assert.equal(changed.pages[0].draft, false);
  const linked = original.replace('draft: true', 'draft: &flag true') + 'other: *flag\n';
  assert.throws(() => preparePublication(linked, { key, status }), /无损更新/);
});
