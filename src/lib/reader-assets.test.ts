import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { readerAsset } from './reader-assets';
import { loadSiteSettings } from './content-config';

test('runtime search refreshes on expiry, clock rollback and withdrawal without SEO', async (t) => {
  let now = Date.parse('2025-01-01T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const original = process.cwd();
  const settings = await loadSiteSettings();
  delete settings.seo;
  const root = await mkdtemp(path.join(tmpdir(), 'qs-reader-assets-'));
  t.after(async () => {
    process.chdir(original);
    await rm(root, { recursive: true, force: true });
  });
  process.chdir(root);
  await mkdir('content');
  const post = {
    id: 'target',
    slug: 'target',
    publishedAt: '2021-12-26T00:00:00Z',
    contentPath: 'content/sample.md',
    title: 'Test',
    excerpt: '',
  };
  const save = async (draft: boolean) =>
    writeFile('content/sitedoc.yaml', stringify({ articles: [{ ...post, draft }] }));
  await save(false);
  await writeFile('content/settings.yaml', stringify(settings));
  await writeFile('content/sample.md', 'Body text');
  const read = async () => readerAsset('search-index.json');
  const hit = await read();
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get('cache-control'), 'no-store');
  assert.match(await hit.text(), /Body text/);
  assert.equal((await readerAsset('rss.xml')).status, 404);
  assert.equal((await readerAsset('sitemap.xml')).status, 404);
  await writeFile('content/sample.md', 'Body edited without metadata changes');
  now += 60_000;
  assert.match(await (await read()).text(), /Body edited/);
  await writeFile('content/sample.md', 'Edit after clock reset');
  now -= 1;
  assert.match(await (await read()).text(), /Edit after clock reset/);
  await save(true);
  assert.deepEqual(await (await read()).json(), []);
  assert.equal((await readerAsset('article-target.jpg')).status, 404);
  await writeFile('content/sample.md', 'New text');
  await save(false);
  assert.match(await (await read()).text(), /New text/);
});
