import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stat as fileInfo } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { client, note, waitForHttp, withServer, work } from '../ci/core.mjs';
import { verifyDeployment } from '../../scripts/verify-deployment.mjs';

const [native, offline, stat] = process.argv.slice(2);
const { ARCH, STATIC_TEST_ID, GITHUB_RUN_ID } = process.env;
const project = 'qs-release-' + GITHUB_RUN_ID + '-' + ARCH;
assert.match(project, /^qs-release-\d+-(amd64|arm64)$/);
const token = randomUUID();
const url = 'http://127.0.0.1:9100';
const home = 'http://127.0.0.1:9002';
const run = (...args) =>
  execFileSync('docker', args, {
    stdio: 'inherit',
    env: { ...process.env, CMS_ADMIN_TOKEN: token, CMS_SITE_URL: url },
  });
const compose = (...args) =>
  run('compose', '--project-name', project, '-f', join(offline, 'compose.yaml'), ...args);
const user = client(url);
const author = client(url, token);

async function verify(name) {
  await waitForHttp(url + '/healthz');
  assert.equal((await user('/api/public/installation')).initialized, false);
  await user('/api/public/readyz', { status: 503 });
  await author('/api/admin/initialize', {
    body: {
      siteTitle: 'QuillStack',
      author: 'Release',
      email: 'example@example.org',
      siteUrl: url,
    },
  });
  await author('/api/admin/articles', {
    body: {
      title: 'Hello',
      slug: 'release-check',
      content: 'Hello from the release',
      draft: false,
    },
  });
  const page = await user('/api/public/articles/resolve?prefix=posts&key=release-check');
  assert.equal(page.content, 'Hello from the release');
  const html = await user('/posts/release-check');
  assert.ok(html.includes('/assets/reader.js'));
  const image = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
  assert.ok(image?.startsWith(url + '/share/images/articles/'));
  const card = await user(image.slice(url.length), { binary: true });
  assert.ok(card.length > 1000 && card[0] === 0xff && card[1] === 0xd8);
  await user('/runtime-config.json', { status: 404 });
  await user('/api/admin/articles', { status: 401 });
  const bundle = unzipSync(await author('/api/admin/export?project=true', { binary: true }));
  assert.ok(bundle['package.json']?.length && bundle['content/sitedoc.yaml']?.length);
  await note(
    name + ' ' + (await verifyDeployment(['--target', 'cms', '--url', url, '--site', url])),
  );
}

try {
  compose('config', '--quiet');
  compose('up', '--detach', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '120');
  await verify('Docker ' + ARCH);
  assert.ok((await fileInfo(join(offline, 'data', 'cms.db'))).size > 0);
  assert.ok((await fileInfo(join(offline, 'data', 'media'))).isDirectory());
  compose('down');
  compose('up', '--detach', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '120');
  await waitForHttp(url + '/api/public/readyz');
  assert.equal((await user('/api/public/archives'))[0].slug, 'release-check');
  await note('Docker ' + ARCH + ' retained the article in ./data after down and up.');
} finally {
  compose('down', '--remove-orphans');
}

// The Linux package must serve the reader, admin, API and cards on its own.
const env = { ...process.env, CMS_ADMIN_TOKEN: token, QUILLSTACK_DATA: work };
const launch = (task) =>
  withServer(join(native, 'start.sh'), [], { cwd: work, env }, url + '/healthz', task);
await launch(() => verify('Native ' + ARCH));
await launch(async () => {
  assert.ok((await user('/api/public/readyz')).ok);
  assert.equal((await user('/api/public/archives'))[0].slug, 'release-check');
  await note('Native ' + ARCH + ' retained the article after restart.');
});

if (ARCH === 'amd64') {
  assert.match(STATIC_TEST_ID, /^sha256:[a-f0-9]{64}$/);
  run(
    'run',
    '-d',
    '--name',
    project + '-static',
    '--network',
    'host',
    '--pull',
    'never',
    '-v',
    join(stat, 'nginx.conf') + ':/etc/nginx/conf.d/default.conf:ro',
    '-v',
    join(stat, 'html') + ':/opt/quillstack-static/html:ro',
    STATIC_TEST_ID,
  );
  try {
    await waitForHttp(home);
    await note('Static archive ' + (await verifyDeployment(['--target', 'static', '--url', home])));
  } finally {
    run('rm', '-f', project + '-static');
  }
}
