import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { parse } from 'yaml';
import sharp from 'sharp';
import { client, note, withApi, work } from './core.mjs';

const token = randomUUID();
const website = randomUUID();
const port = 8787;
const site = 'http://127.0.0.1:' + port;
const owner = client(site, token);
const reader = client(site);
const download = () => owner('/api/admin/export?project=true', { binary: true });
const settings = '/api/admin/settings';
const articles = '/api/admin/articles';
const source = join(work, 'source');
const published = 'ci-round-trip';
const draft = 'ci-unpublished';
const media = await sharp({ create: { width: 5, height: 5, channels: 3, background: '#00acc1' } })
  .png()
  .toBuffer();
const bodyPath = (path) => (path.startsWith('content/') ? path : 'content/posts/' + path);
const service = (storage, seed, run, database) =>
  withApi({ storage, port, site, token, database, seed }, run);

function inspect(archive) {
  const files = unzipSync(archive);
  const yaml = (name) => parse(Buffer.from(files['content/' + name + '.yaml']).toString());
  const doc = yaml('sitedoc');
  const active = doc.articles.find((article) => article.id === published);
  assert.ok(active);
  assert.ok(!doc.articles.some((article) => article.id === draft));
  assert.ok(Buffer.from(files[bodyPath(active.contentPath)]).toString().includes('revision two'));
  assert.equal(yaml('settings').readerServices.umamiWebsiteId, website);
  const entries = Object.entries(files).filter(([path]) => /^(content|public)\//.test(path));
  assert.ok(entries.some(([path, data]) => path.startsWith('public/') && media.equals(data)));
  assert.ok(!entries.some(([, bytes]) => Buffer.from(bytes).includes('PRIVATE-CI-DRAFT')));
  return {
    posts: doc.articles.map((post) => {
      const bytes = files[bodyPath(post.contentPath)];
      assert.ok(bytes, 'Missing article body');
      return [post.id, post.slug, bytes];
    }),
    friends: yaml('friends'),
    categories: yaml('settings').categories,
  };
}

await mkdir(source);
const initial = await service(source, true, async () => {
  const config = await owner(settings);
  await owner(settings, {
    method: 'PUT',
    body: { ...config, readerServices: { umamiWebsiteId: website } },
  });
  const uploaded = await owner('/api/admin/uploads?name=ci.png', { body: media });
  const image = '\n\n![pixel](' + uploaded.url + ')';
  await owner(articles, {
    body: {
      id: published,
      slug: published,
      title: 'CI migration',
      content: 'revision one' + image,
      draft: false,
    },
  });
  const old = await owner(articles + '/' + published);
  await owner(articles + '/' + published, {
    method: 'PUT',
    body: { editVersion: old.editVersion, content: 'revision two' + image },
  });
  await owner(articles, {
    body: { id: draft, slug: draft, title: 'Draft', content: 'PRIVATE-CI-DRAFT', draft: true },
  });
  await reader('/api/public/articles/resolve?prefix=posts&key=' + draft, { status: 404 });
  return download();
});
const expected = inspect(initial);
await service(source, false, async () => {
  assert.equal((await owner(articles + '/' + draft)).draft, true);
  assert.deepEqual(inspect(await download()), expected);
});

async function restore(name, archive, database) {
  const storage = join(work, name);
  await mkdir(storage);
  const endpoint = '/api/admin/import';
  const apply = (snapshot) =>
    Buffer.concat([Buffer.from(JSON.stringify({ snapshot }) + '\n'), archive]);
  const exported = await service(
    storage,
    false,
    async () => {
      const status = async () => (await reader('/api/public/installation')).initialized;
      assert.equal(await status(), false);
      await reader('/api/public/readyz', { status: 503 });
      await owner(endpoint + '?dryRun=true', { body: archive.subarray(0, 64), status: 400 });
      const plan = await owner(endpoint + '?dryRun=true', { body: archive });
      assert.ok(plan.ok && plan.snapshot);
      const review = await owner(endpoint + '?review=true&dryRun=true', {
        body: apply(plan.snapshot),
      });
      assert.equal(review.articles, expected.posts.length);
      assert.equal(await status(), false);
      await owner(endpoint + '?review=true', { body: apply(review.snapshot) });
      assert.equal(await status(), true);
      await owner(endpoint + '?review=true', { body: apply(plan.snapshot), status: 409 });
      await owner(endpoint, { body: archive.subarray(0, 64), status: 400 });
      assert.equal((await reader('/api/community/me')).installed, false);
      assert.equal((await owner(articles)).total, expected.posts.length);
      assert.equal((await owner('/api/admin/community/comments')).total, 0);
      const result = await download();
      assert.deepEqual(inspect(result), expected);
      return result;
    },
    database,
  );
  await service(
    storage,
    true,
    async () => {
      assert.ok((await reader('/api/public/readyz')).ok);
      assert.deepEqual(inspect(await download()), expected);
    },
    database,
  );
  await note(
    name +
      ' imported and restarted, ' +
      expected.posts.length +
      ' public posts, media, settings and Umami verified',
  );
  return exported;
}

const mysql = await restore(
  'mysql',
  initial,
  'mysql://root:disposable@127.0.0.1:3306/quillstack_test_ci_migration',
);
await restore('sqlite', mysql);
