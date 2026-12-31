import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { draftAsset } from './draft-asset';

test('draft preview supports CMS image types and bounded attachment namespaces', () => {
  for (const ext of ['svg','PNG','ico','jpg','webp','heic','bmp','tiff','jxl']) {
    assert.match(draftAsset('/images/图片.' + ext)!.type, /^image\//);
  }
  assert.equal(draftAsset('/uploads/notes.txt')?.type, 'text/plain; charset=utf-8');
  assert.equal(draftAsset('/uploads/media.OPUS')?.type, 'audio/ogg');
  assert.equal(draftAsset('/files/test.mp4')?.type, 'video/mp4');
  assert.equal(draftAsset('/files/test.zip')?.download, true);
  for (const name of ['/files/../x.png','/uploads/.env','/files/script.js','/files/data.html',
    '/secret.txt','/x\\test.png','//outside/test.png','/images/x.png:file']) assert.equal(draftAsset(name), undefined);
});

test('draft preview keeps posts as the default and selects standalone pages explicitly', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'qs-preview-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const content = path.join(cwd, 'content');
  await mkdir(content);
  const common = { id: 'shared', draft: true, excerpt: '', publishedAt: '2026-01-01T00:00:00Z' };
  const doc = JSON.stringify({
    articles: [{ ...common, slug: 'post', title: 'Post', contentPath: 'content/post.md' }],
    pages: [
      { ...common, slug: 'page', title: 'Page & A', contentPath: 'content/page.md' },
      { ...common, id: 'page', slug: 'other', title: 'Other', contentPath: 'content/other.md' },
    ],
  });
  const page = 'Page draft $x^2$\n\n@[video](/files/demo.mp4)\n\n<script>bad()</script>';
  await writeFile(path.join(content, 'sitedoc.yaml'), doc);
  await writeFile(path.join(content, 'post.md'), 'Article draft');
  await writeFile(path.join(content, 'page.md'), page);
  const loader = pathToFileURL(createRequire(path.resolve('package.json')).resolve('tsx')).href;
  const script = path.resolve('scripts/preview-draft.ts');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', loader, script, '--stdout', ...args], { cwd, encoding: 'utf8' });
  const post = run('shared');
  assert.equal(post.status, 0, post.stderr);
  assert.match(post.stdout, /Article draft/);
  assert.doesNotMatch(post.stdout, /Page draft/);
  const result = run('--page', 'shared');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Page &amp; A/);
  assert.match(result.stdout, /Page draft/);
  assert.match(result.stdout, /<math\b/);
  assert.match(result.stdout, /<video[^>]*src="\/files\/demo.mp4"/);
  assert.doesNotMatch(result.stdout, /Article draft|<script|bad\(\)/);
  const ambiguous = run('page', '--page');
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /多个匹配项/);
  assert.equal(await readFile(path.join(content, 'sitedoc.yaml'), 'utf8'), doc);
  assert.equal(await readFile(path.join(content, 'page.md'), 'utf8'), page);
});
