import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDocument } from 'yaml';

const [native, docker, stat] = process.argv.slice(2);
const { VERSION, IMAGE } = process.env;
assert.match(VERSION, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,70}$/);
assert.match(IMAGE, /^ghcr\.io\/[a-z0-9-]+\/[a-z0-9_.-]+$/);

// Edit the YAML nodes so the standalone file and the offline package keep the deployment notes.
const config = parseDocument(await readFile('docker-compose.yml', 'utf8'));
if (config.errors.length) throw config.errors[0];
config.commentBefore = [
  ` QuillStack ${VERSION} 预构建镜像，将本文件命名为 compose.yaml`,
  ' 离线部署   先运行 docker load --input images.tar，再给下面的启动命令加上 --pull never',
  ' 纯静态站   docker compose --profile static up -d    → http://127.0.0.1:9002',
  ' CMS 首装   在同目录的 .env 中设置 CMS_ADMIN_TOKEN，可用 openssl rand -hex 32 生成随机令牌',
  ' 启动 CMS   docker compose --profile cms up -d       → http://127.0.0.1:9100/admin/',
  ' 升级时请沿用原来的 Compose 项目名，以便继续使用原有数据卷。',
].join('\n');
config.contents.items.unshift(config.createPair('name', 'quillstack-release'));
const services = config.get('services');
for (const { value: service } of services.items) {
  const [, component] = /^quillstack-(static|web|api|template):local$/.exec(service.get('image'));
  service.set('image', IMAGE + ':' + component + '-' + VERSION);
  service.delete('build');
}
services.setIn(['static', 'ports', 0], '${STATIC_PORT:-127.0.0.1:9002}:80');
services.setIn(['web', 'ports', 0], '${CMS_PORT:-127.0.0.1:9100}:80');
const api = services.get('api');
const env = api.get('environment');
env.set('CMS_SITE_URL', '${CMS_SITE_URL:-http://127.0.0.1:9100}');
// A binary release starts with a blank site. Never mount a local checkout as sample data.
env.set('CMS_SEED_CONTENT', 'false');
env.get('CMS_SEED_CONTENT', true).comment = ' 发布版从空站开始，请在后台新建或导入站点';
env.delete('CMS_CONTENT_DIR');
const volumes = api.get('volumes');
volumes.items = volumes.items.filter(({ value }) =>
  ['cms-data:/data', 'templates:/templates:ro'].includes(value),
);
await writeFile(
  join(docker, 'compose.yaml'),
  config.toString({ lineWidth: 0, flowCollectionPadding: false }),
);

// Keep the URL, media and cache rules in sync with the shipped containers.
for (const [edition, folder, port] of [
  ['cms', native, 9100],
  ['static', stat, 9002],
]) {
  const root = edition === 'cms' ? '/opt/quillstack/web' : '/opt/quillstack-static/html';
  let text = (await readFile('deploy/' + edition + '.conf', 'utf8'))
    .replace('listen 80;', 'listen 127.0.0.1:' + port + ';')
    .replace('root /usr/share/nginx/html;', 'root ' + root + ';');
  if (edition === 'cms') {
    text = text.replace(
      /  # Compose service discovery[\s\S]*?  set \$upstream api:8787;/,
      '  set $upstream 127.0.0.1:8787;',
    );
    assert.ok(text.includes('set $upstream 127.0.0.1:8787;') && !text.includes('127.0.0.11'));
  }
  assert.ok(text.includes(root + ';') && text.includes('127.0.0.1:' + port + ';'));
  await writeFile(join(folder, 'nginx.conf'), text);
}
