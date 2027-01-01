import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { deployment } from './setup-cms.mjs';
import { preview, previewApiUrl } from './preview.mjs';

const source = (name) => readFile(new URL('../' + name, import.meta.url), 'utf8');

test('first-run configuration selects the DB and seeds only on request',()=>{
  const args={site:'http://localhost:9100/',port:'9100',seed:false};
  const file=deployment(args);
  assert.match(file,/CMS_SEED_CONTENT=false/);
  assert.match(file,/DATABASE_URL='sqlite:\/\/\/data\/cms.db\?mode=rwc'/);
  assert.match(file,/CMS_ADMIN_TOKEN=[a-f0-9]{64}\n/);
  assert.notEqual(file,deployment(args));
  const mysql=deployment({...args,mysql:'mysql://user@db:3306/blog',seed:true});
  assert.match(mysql,/CMS_SEED_CONTENT=true/);
  assert.match(mysql,/DATABASE_URL='mysql:\/\/user@db:3306\/blog'/);
  assert.throws(()=>deployment({...args,port:'0'}));
  assert.throws(()=>deployment({...args,site:'http://test/dir/'}));
  assert.throws(()=>deployment({...args,mysql:''}));
});

test('首装拒绝缺少库名或含未编码片段的配置，兼容编码后的数据库凭据和连接选项', () => {
  const args = { site: 'https://blog.example', port: '9100', seed: false };
  const mysql = 'mysql://user:p%23word@db:3306/blog?ssl-mode=REQUIRED';
  assert.ok(deployment({ ...args, mysql }).includes("DATABASE_URL='" + mysql + "'"));
  for (const mysql of ['mysql://db//', 'mysql://db:0/blog', 'mysql://db/blog#unexpected', 'mysql://db/a/b']) {
    assert.throws(() => deployment({ ...args, mysql }), /MySQL/);
  }
  for (const site of ['https:blog.example', 'https://blog.example/?', 'https://blog.example#']) {
    assert.throws(() => deployment({ ...args, site }), /根地址/);
  }
});

test('开发与预览保留 API 子路径，拒绝向浏览器暴露账号或查询参数', () => {
  assert.equal(previewApiUrl('https://API.example:443/app/gateway///'), 'https://api.example/app/gateway');
  assert.equal(previewApiUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  for (const api of ['https://user:private@api.example', 'https://api.example?token=private',
    'https://api.example/#private', 'https://host:invalid', 'ftp://api.example', 'https:api.example']) {
    assert.throws(() => preview({ cms: true, api }), error =>
      error.message.includes('CMS_API_URL') && !error.message.includes('private'));
  }
});

test('Compose keeps CMS state across a restart and permits installation on an empty database', async () => {
  const { services: { api, web, template } } = parse(await source('docker-compose.yml'));
  assert.equal(api.depends_on.template.condition, 'service_completed_successfully');
  assert.equal(web.depends_on.api.condition, 'service_healthy');
  assert.equal(api.restart, 'unless-stopped');
  assert.equal(web.restart, 'unless-stopped');
  assert.ok(!template.restart || template.restart === 'no');
  assert.equal(api.stop_signal, 'SIGINT');
  for (const service of [api, web]) {
    const probe = service.healthcheck.test.join(' ');
    assert.match(probe, /\/healthz\b/);
    assert.doesNotMatch(probe, /readyz/);
  }
  assert.ok(api.volumes.includes('cms-data:/data'));
  assert.ok(api.volumes.includes('./content:/site/content:ro'));
  assert.ok(api.volumes.includes('./public:/site/public:ro'));
  assert.match(api.environment.DATABASE_URL, /sqlite:\/\/\/data\/cms\.db/);
  assert.match(api.environment.CMS_MEDIA_DIR, /\/data\/media/);
  assert.match(api.environment.CMS_PUBLIC_API_URL, /CMS_PUBLIC_API_URL:-\$\{CMS_API_URL:-/);
  assert.doesNotMatch(JSON.stringify(web), /CMS_ADMIN_TOKEN|CMS_MAIL_TOKEN|DATABASE_URL/);
  const build = await source('services/cms/Dockerfile');
  assert.match(build, /target=\/build\/target,sharing=locked/);
  assert.match(build, /cargo clean --release --locked -p quillstack-cms\s*\\\s*&& cargo build --release --locked/);
});

test('发布版 Compose 保留中文注释，使用版本镜像并从空站开始', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qs-release-compose-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [native, docker, site] = await Promise.all(
    ['native', 'docker', 'static'].map((name) => mkdtemp(join(dir, name))),
  );
  const image = 'ghcr.io/example/quillstack';
  const result = spawnSync(process.execPath, ['.github/release/config.mjs', native, docker, site], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, IMAGE: image, VERSION: 'v1' },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);

  const text = await readFile(join(docker, 'compose.yaml'), 'utf8');
  assert.match(text, /CMS_ADMIN_TOKEN: .*#.*\p{Script=Han}/u);
  assert.match(text, /cms-data:\/data .*#.*\p{Script=Han}/u);
  assert.doesNotMatch(text, /npm run setup:cms|--build|\.\/(?:content|public):/);
  const { name, services } = parse(text);
  assert.equal(name, 'quillstack-release');
  for (const [component, service] of Object.entries(services)) {
    assert.equal(service.image, `${image}:${component}-v1`);
    assert.ok(!service.build);
  }
  assert.deepEqual(services.static.ports, ['${STATIC_PORT:-127.0.0.1:9002}:80']);
  assert.deepEqual(services.web.ports, ['${CMS_PORT:-127.0.0.1:9100}:80']);
  assert.deepEqual(services.api.volumes, ['cms-data:/data', 'templates:/templates:ro']);
  assert.equal(services.api.environment.CMS_SEED_CONTENT, 'false');
  assert.equal(services.api.environment.CMS_CONTENT_DIR, undefined);
});

test('fixed CMS entry files cannot validate stale cache entries after a release', async () => {
  const conf = await source('deploy/cms.conf');
  const entry = [...conf.matchAll(/location ~ (\S+) \{([^{}]+)\}/g)]
    .find(([, pattern]) => new RegExp(pattern).test('/runtime-config.json'));
  assert.ok(entry);
  const location = new RegExp(entry[1]);
  for (const path of ['reader.js', 'admin.js', 'reader.css', 'admin.css', 'site.css']) {
    assert.ok(location.test('/assets/' + path), path);
  }
  for (const path of ['/api/public/settings', '/files/admin.js', '/posts/reader.js']) {
    assert.ok(!location.test(path), path);
  }
  for (const block of [entry[2], conf.match(/location \/admin\/ \{([^{}]+)\}/)?.[1]]) {
    assert.match(block, /Cache-Control "no-store"/);
    assert.match(block, /etag off/);
    assert.match(block, /if_modified_since off/);
  }
});

test('a template upgrade replaces the ZIP on its own volume without invalidating an open reader', async (t) => {
  const { services: { api, template } } = parse(await source('docker-compose.yml'));
  const dockerfile = await source('Dockerfile');
  const stage = dockerfile.split(/ AS template\r?\n/)[1].split(/\r?\nFROM /)[0];
  const [shell, flags, program, name, input] = JSON.parse(stage.match(/^ENTRYPOINT (.+)$/m)[1]);
  assert.equal(input, '/opt/template.zip');
  assert.match(stage, /^WORKDIR \/templates\r?$/m);
  assert.ok(template.volumes.includes('templates:/templates'));
  assert.ok(api.volumes.includes('templates:/templates:ro'));
  assert.equal(api.environment.CMS_TEMPLATE_FILE, '/templates/template.zip');
  assert.match(program, /mktemp \.template\..*cmp .*chmod 0644 .*mv -f "\$tmp" template\.zip$/);

  // The Docker entry point is a POSIX program. Git Bash can also run this
  // integration check on Windows when explicitly selected by the test runner.
  const interpreter = process.platform === 'win32' ? process.env.QS_TEST_POSIX_SH : shell;
  if (!interpreter) return;
  const cwd = await mkdtemp(join(tmpdir(), 'qs-template-volume-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const target = join(cwd, 'template.zip');
  const install = () => spawnSync(interpreter, [flags, program, name, 'source.zip'], {
    cwd, encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  await writeFile(target, 'previous');
  await writeFile(join(cwd, 'source.zip'), '');
  const failed = install();
  assert.ifError(failed.error);
  assert.notEqual(failed.status, 0);
  assert.equal(await readFile(target, 'utf8'), 'previous');
  await writeFile(join(cwd, 'source.zip'), 'updated');
  const old = await open(target, 'r');
  try {
    const result = install();
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await old.readFile('utf8'), 'previous');
    assert.equal(await readFile(target, 'utf8'), 'updated');
    assert.ok((await stat(target)).mode & 0o004);
    assert.deepEqual((await readdir(cwd)).sort(), ['source.zip', 'template.zip']);
  } finally {
    await old.close();
  }
});
