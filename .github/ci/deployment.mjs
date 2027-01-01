import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, stat as fileInfo, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { parse } from 'yaml';
import { client, note, waitForHttp } from './core.mjs';

const cms = 'http://127.0.0.1:9100';
const stat = 'http://127.0.0.1:9002';
const token = process.env.CMS_ADMIN_TOKEN;
assert.ok(token);
assert.equal(process.env.CMS_SITE_URL, cms);
assert.match(process.env.COMPOSE_PROJECT_NAME, /^qs-ci-\d+-\d+$/);
const cmsID = execFileSync('docker', ['compose', 'ps', '-q', 'cms'], { encoding: 'utf8' }).trim();
const [container] = JSON.parse(execFileSync('docker', ['inspect', cmsID]));
assert.deepEqual(container.Mounts.map(({ Type, Source, Destination }) => [Type, Source, Destination]),
  [['bind', resolve('data'), '/data']]);
assert.equal(container.Config.Healthcheck, undefined);
assert.ok((await fileInfo('data/cms.db')).size > 0);
assert.ok((await fileInfo('data/media')).isDirectory());
const processInfo = execFileSync('docker', ['exec', cmsID, 'cat', '/proc/1/status'], { encoding: 'utf8' });
assert.match(processInfo, /^Uid:\s+[1-9]\d*\s+/m);
assert.match(processInfo, /^CapEff:\s+0+$/m);
const admin = client(cms, token);
const readers = [client(stat), client(cms)];
const [settings, archives] = await Promise.all([
  readers[1]('/api/public/settings'),
  readers[1]('/api/public/archives'),
]);
const search = await readers[0]('/search-index.json');
assert.deepEqual(archives.map((item) => item.slug).sort(), search.map((item) => item.slug).sort());
const flags = settings.articleRoutes ?? {};
const original = parse(await readFile('content/sitedoc.yaml', 'utf8')).articles;
const ids = new Map(original.map((entry) => [entry.slug, entry.id]));
let count = 0;
for (const { slug } of archives) {
  const id = ids.get(slug);
  assert.ok(id);
  const routes = ['/posts/' + slug];
  if (flags.postsId) routes.push('/posts/' + id);
  if (flags.postSlug) routes.push('/post/' + slug);
  if (flags.postId) routes.push('/post/' + id);
  for (const route of routes) {
    for (const reader of readers) {
      const html = await reader(route);
      assert.match(html, /<html[\s>]/i);
      assert.ok(!html.includes(token));
      count++;
    }
  }
}
for (const reader of readers) await reader('/posts/this-ci-post-does-not-exist', { status: 404 });
await readers[1]('/api/admin/settings', { status: 401 });
await note(
  'Static and CMS reader requests: ' +
    count +
    ' article routes, plus unauthorized and missing paths',
);
const path = '/api/admin/articles';
const key = 'ci-preserved-draft';
await admin(path, {
  body: { id: key, slug: key, draft: true, title: 'Temporary draft', content: 'ci-private-marker' },
});
const old = await admin(path + '/' + key);
// Simulate a backup restored without owner write bits. Only touch the CI fixture
// after SQLite has closed its journal and the service has completely stopped.
execFileSync('docker', ['compose', 'stop', 'cms'], { stdio: 'inherit' });
await chmod('data/cms.db', 0o400);
await chmod('data/media', 0o500);
execFileSync(
  'docker',
  [
    'compose',
    'up',
    '--no-deps',
    '--no-build',
    '--force-recreate',
    '--detach',
    'cms',
  ],
  { stdio: 'inherit' },
);
await waitForHttp(cms + '/api/public/readyz');
const draft = await admin(path + '/' + key);
assert.equal(draft.content, old.content);
assert.ok(draft.draft);
assert.ok((await fileInfo('data/cms.db')).mode & 0o200);
assert.ok((await fileInfo('data/media')).mode & 0o200);
const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0b8' } })
  .png()
  .toBuffer();
const upload = await admin('/api/admin/uploads?name=ci.png', { body: png });
await readers[1](upload.url, { status: 404 });
const preview = '/api/admin/media?path=' + encodeURIComponent(upload.url);
assert.deepEqual(await admin(preview, { binary: true }), png);
await readers[1]('/posts/' + key, { status: 404 });

const project = unzipSync(await admin('/api/admin/export?project=true', { binary: true }));
const posts = parse(Buffer.from(project['content/sitedoc.yaml']).toString()).articles;
assert.equal(posts.length, archives.length);
assert.ok(!posts.some((post) => post.id === key));
const articleFile = (path) => (path.startsWith('content/') ? path : 'content/posts/' + path);
for (const post of posts) {
  const source = original.find((item) => item.id === post.id);
  assert.equal(source.slug, post.slug);
  const file = resolve(articleFile(source.contentPath));
  assert.ok(file.startsWith(resolve('content') + sep));
  assert.ok((await readFile(file)).equals(project[articleFile(post.contentPath)]));
}
const output = resolve('_qs/ci-export');
await mkdir('_qs', { recursive: true });
await mkdir(output);
for (const [name, bytes] of Object.entries(project)) {
  const target = resolve(output, name);
  assert.ok(
    target.startsWith(output + sep) && !name.includes('\\') && !name.split('/').includes('..'),
  );
  assert.ok(!/^(?:\.git\/|node_modules\/|\.env|services\/|cms-web\/|_qs\/)/i.test(name));
  assert.ok(!Buffer.from(bytes).includes(token));
  if (name.endsWith('/')) continue;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
}
await note(
  'Recreated the CMS with a read-only SQLite file and media directory in ./data. Uploads work, public posts match and the draft stayed private.',
);
