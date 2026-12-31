import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { incrementalBuild, staticInputs } from './static-build';

test('unchanged static builds reuse only intact artifacts until publication time', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'qs-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = (name: string) => path.join(root, name);
  for (const dir of ['content', 'src', 'public', 'static', 'out']) await mkdir(file(dir));
  const publishedAt = '2030-01-01T12:00:00Z';
  let now = Date.parse(publishedAt) - 500;
  const doc = {
    articles: [
      {
        publishedAt,
        title: 'title',
        slug: 'one',
        id: 'id',
        contentPath: 'content/a.md',
        excerpt: '',
      },
    ],
  };
  await writeFile(file('content/sitedoc.yaml'), JSON.stringify(doc));
  await writeFile(file('content/a.md'), 'body');
  const clock = () => now;
  let runs = 0;
  const run = async (instant: string) => {
    assert.equal(instant, new Date(now).toISOString());
    runs++;
    for (const name of ['index.html', '404.html', 'search-index.json'])
      await writeFile(file('out/' + name), 'content' + runs);
    await writeFile(file('public/rss.xml'), 'rss' + runs);
  };
  const build = async () => (await incrementalBuild(root, run, clock)).reused;
  assert.equal(await build(), false);
  assert.equal(await build(), true);
  // The cached output check crosses the publication boundary. The rebuild's
  // frozen timestamp must include the newly visible post on this invocation.
  const beforePublication = now;
  now = Date.parse(publishedAt);
  let checks = 0;
  const crossing = () => (checks++ === 0 ? beforePublication : now);
  assert.equal((await incrementalBuild(root, run, crossing)).reused, false);
  assert.equal(await build(), true);
  now = beforePublication;
  assert.equal(await build(), false);
  assert.equal(await build(), true);
  for (const name of [
    'src/api.ts',
    'content/a.md',
    'public/photo.png',
    'static/legacy.png',
    'public/rss.xml',
    'out/404.html',
    'package-lock.json',
    '.env.local',
  ]) {
    await writeFile(file(name), 'fixture-private' + runs);
    assert.equal(await build(), false, name);
    assert.equal(await build(), true, name);
  }
  assert.doesNotMatch(
    await readFile(file('_qs/static-build.json'), 'utf8'),
    /fixture-private|\.env/,
  );
  assert.notEqual(
    await staticInputs(root, now, { NEXT_PUBLIC_NAME: 'one' }),
    await staticInputs(root, now, { NEXT_PUBLIC_NAME: 'two' }),
  );
  await rm(file('out/index.html'));
  await assert.rejects(
    incrementalBuild(root, async () => {}, clock),
    /不完整/,
  );
  await assert.rejects(
    incrementalBuild(
      root,
      async (stamp) => {
        await run(stamp);
        await writeFile(file('content/a.md'), 'changed during build');
      },
      clock,
    ),
    /构建期间/,
  );
  assert.equal(await build(), false);
  assert.equal(await build(), true);
});

test('custom images in generated folders are still source files', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'qs-images-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = (name: string) => path.join(root, name);
  for (const name of ['content', 'public/og', 'public/_qs-images'])
    await mkdir(file(name), { recursive: true });
  await writeFile(file('content/sitedoc.yaml'), '{"articles":[]}');
  const fingerprint = () => staticInputs(root, 0, {});
  const empty = await fingerprint();
  for (const name of ['og/home.jpg', 'og/article-示例.jpg', '_qs-images/' + 'a'.repeat(24) + '-480.webp'])
    await writeFile(file('public/' + name), 'generated');
  assert.equal(await fingerprint(), empty);
  await writeFile(file('public/og/custom.png'), 'cover');
  const withCustomCover = await fingerprint();
  assert.notEqual(withCustomCover, empty);
  await writeFile(file('public/_qs-images/original.jpg'), 'source');
  assert.notEqual(await fingerprint(), withCustomCover);
});
