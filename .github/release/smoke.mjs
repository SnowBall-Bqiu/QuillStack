import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { client, note, waitForHttp, withServer, work } from '../ci/core.mjs';
import { verifyDeployment } from '../../scripts/verify-deployment.mjs';

const [native, offline, stat] = process.argv.slice(2);
const { ARCH, IMAGE, VERSION, GITHUB_RUN_ID } = process.env;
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
  run(
    'compose',
    '--project-name',
    project,
    '-f',
    join(offline, 'compose.yaml'),
    '--profile',
    'static',
    '--profile',
    'cms',
    ...args,
  );
const user = client(url);
const author = client(url, token);

async function verify(name) {
  await waitForHttp(home);
  await waitForHttp(url + '/healthz');
  await note(name + ' ' + (await verifyDeployment(['--target', 'static', '--url', home])));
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
  assert.ok((await user('/posts/release-check')).includes('/assets/reader.js'));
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
} finally {
  compose('down', '--volumes', '--remove-orphans');
}

// Use packaged host Nginx configurations, with no Compose network or service aliases.
function nginx(name, folder, dir, root) {
  run(
    'run',
    '-d',
    '--name',
    project + '-' + name,
    '--network',
    'host',
    '--pull',
    'never',
    '-v',
    join(folder, 'nginx.conf') + ':/etc/nginx/conf.d/default.conf:ro',
    '-v',
    join(folder, dir) + ':' + root + ':ro',
    IMAGE + ':' + name + '-' + VERSION,
  );
}
try {
  nginx('web', native, 'web', '/opt/quillstack/web');
  nginx('static', stat, 'html', '/opt/quillstack-static/html');
  const env = { ...process.env, CMS_ADMIN_TOKEN: token, QUILLSTACK_DATA: work };
  const launch = (task) =>
    withServer(
      join(native, 'start.sh'),
      [],
      { cwd: work, env },
      'http://127.0.0.1:8787/healthz',
      task,
    );
  await launch(() => verify('Native ' + ARCH));
  await launch(async () => {
    assert.ok((await user('/api/public/readyz')).ok);
    assert.equal((await user('/api/public/archives'))[0].slug, 'release-check');
    await note('Native ' + ARCH + ' retained the article after restart.');
  });
} finally {
  run('rm', '-f', project + '-web', project + '-static');
}
