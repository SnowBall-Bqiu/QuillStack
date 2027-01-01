import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { deployment, prepareData } from './setup-cms.mjs';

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

test('只向空的 ./data 复制首次导入的内容，不覆盖已有站点', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'qs-setup-data-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await prepareData(root, false);
  assert.deepEqual(await readdir(join(root, 'data')), []);
  await mkdir(join(root, 'content'));
  await mkdir(join(root, 'public', 'og'), { recursive: true });
  await writeFile(join(root, 'content', 'sitedoc.yaml'), 'articles: []');
  await writeFile(join(root, 'public', 'proof.png'), 'original');
  await writeFile(join(root, 'public', '.env'), 'private');
  await prepareData(root, true);
  assert.deepEqual(await readdir(join(root, 'data', 'public')), ['proof.png']);
  await writeFile(join(root, 'content', 'sitedoc.yaml'), 'changed');
  await assert.rejects(prepareData(root, true), /已有文件/);
  assert.equal(await readFile(join(root, 'data', 'content', 'sitedoc.yaml'), 'utf8'), 'articles: []');
});

test('源码 Compose 只启动 CMS，唯一持久化目录是 ./data', async () => {
  const { services, volumes } = parse(await source('docker-compose.yml'));
  assert.deepEqual(Object.keys(services), ['cms']);
  const { cms } = services;
  assert.equal(volumes, undefined);
  assert.equal(cms.profiles, undefined);
  assert.equal(cms.depends_on, undefined);
  assert.equal(cms.build.target, 'cms');
  assert.equal(cms.restart, 'unless-stopped');
  assert.deepEqual(cms.cap_drop, ['ALL']);
  assert.deepEqual(cms.cap_add, ['CHOWN', 'DAC_OVERRIDE', 'SETUID', 'SETGID']);
  assert.deepEqual(cms.volumes, ['./data:/data']);
  assert.match(cms.environment.DATABASE_URL, /sqlite:\/\/\/data\/cms\.db/);
  assert.equal(cms.environment.CMS_MEDIA_DIR, undefined);
  assert.equal(cms.environment.CMS_PUBLIC_API_URL, undefined);
  const dockerfile = await source('Dockerfile');
  const stage = dockerfile.split(/ AS cms\r?\n/)[1].split(/\r?\nFROM /)[0];
  for (const part of ['build-api', 'build-cms', 'build-template', 'chinese-font']) {
    assert.ok(stage.includes('COPY --from=' + part + ' '), part);
  }
  assert.ok(stage.includes('CMS_MEDIA_DIR=/data/media'));
  assert.ok(stage.includes('STOPSIGNAL SIGINT'));
  assert.equal(cms.healthcheck, undefined);
  assert.doesNotMatch(stage, /^HEALTHCHECK\b/m);
  assert.ok(stage.includes('ENTRYPOINT ["/usr/local/bin/quillstack-cms"]'));
  const bootstrap = await source('deploy/cms-entrypoint.sh');
  assert.match(bootstrap, /exec setpriv .*--clear-groups --no-new-privs/);
  assert.doesNotMatch(bootstrap, /chown -R|chmod 777/);
  assert.match(dockerfile, /target=\/build\/target,sharing=locked/);
  assert.match(dockerfile, /cargo clean --release --locked -p quillstack-cms\s*\\\s*&& cargo build --release --locked/);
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
  assert.match(text, /\.\/data:\/data .*#.*\p{Script=Han}/u);
  assert.doesNotMatch(text, /npm run setup:cms|--build|\.\/(?:content|public):/);
  const { name, services, volumes } = parse(text);
  assert.equal(volumes, undefined);
  assert.equal(name, 'quillstack-release');
  assert.deepEqual(Object.keys(services), ['cms']);
  assert.equal(services.cms.image, image + ':v1');
  assert.equal(services.cms.build, undefined);
  assert.equal(services.cms.profiles, undefined);
  assert.doesNotMatch(text, /--profile|STATIC_PORT|:static-|纯静态站由 Nginx/);
  assert.deepEqual(services.cms.ports, ['${CMS_PORT:-127.0.0.1:9100}:9100']);
  assert.deepEqual(services.cms.volumes, ['./data:/data']);
  assert.equal(services.cms.healthcheck, undefined);
  assert.equal(services.cms.environment.CMS_SEED_CONTENT, undefined);
  assert.equal(services.cms.environment.CMS_CONTENT_DIR, undefined);
});

test('Linux 部署包无需额外 Web 服务即可启动，保留同源反向代理示例', async () => {
  const script = await source('.github/release/start.sh');
  assert.match(script, /127\.0\.0\.1:9100/);
  assert.ok(script.includes('CMS_WEB_DIR="$package/web"'));
  assert.ok(script.includes('exec "$package/bin/quillstack-cms"'));
  const proxy = await source('deploy/cms.conf');
  assert.ok(proxy.includes('proxy_pass http://127.0.0.1:9100;'));
  assert.doesNotMatch(proxy, /try_files|api:8787|runtime-config/);
  const pack = await source('.github/release/pack.sh');
  assert.ok(pack.includes('docker image save -o "$docker/images.tar" "$ref"'));
  assert.ok(pack.includes('archive "$stat"'));
  assert.match(pack, /frontend-source\.tar\.gz/);
  assert.match(pack, /diff -qr dist\/cms/);
  assert.ok(pack.includes('ref="$IMAGE:$VERSION"'));
  assert.doesNotMatch(pack, /:static-|static-\$VERSION/);
});

test('发布工作流只让最新稳定版更新 latest，演练默认不推送镜像', async () => {
  const workflow = parse(await source('.github/workflows/release.yml'));
  assert.equal(workflow.on.workflow_dispatch.inputs.publish_images.default, false);
  assert.match(workflow.jobs.images.if, /inputs\.publish_images/);
  assert.equal(workflow.jobs.images.permissions.packages, 'write');
  const publish = await source('.github/release/publish-images.sh');
  assert.ok(publish.includes('releases/latest'));
  assert.match(publish, /\.prerelease.*== false/);
  assert.match(publish, /--all --preserve-digests.*\$image@\$digest.*\$image:latest/);
  assert.ok(publish.includes('"docker://$image:$VERSION"'));
  assert.doesNotMatch(publish, /static-latest|:cms-|static-\$VERSION|:static-/);
});
