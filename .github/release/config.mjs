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
  ' CMS 镜像按版本固定，如需跟随最新稳定版，可将版本标签替换为 latest。',
  ' 离线部署   先运行 docker load --input images.tar，再给下面的启动命令加上 --pull never',
  ' 纯静态站   请下载同版本的独立静态站压缩包，直接部署 html/ 目录。',
  ' CMS 首装   在同目录的 .env 中设置 CMS_ADMIN_TOKEN，可用 openssl rand -hex 32 生成随机令牌',
  ' 启动 CMS   docker compose up -d                     → http://127.0.0.1:9100/admin/',
  ' 升级时请沿用原来的 Compose 项目名，以便继续使用原有数据卷。',
].join('\n');
config.contents.items.unshift(config.createPair('name', 'quillstack-release'));
const services = config.get('services');
services.delete('static');
assert.deepEqual(services.items.map(({ key }) => key.value), ['cms']);
// YAML attaches the first service's comment to the services map.
services.commentBefore = undefined;
services.items[0].key.spaceBefore = false;
const cms = services.get('cms');
cms.set('image', IMAGE + ':' + VERSION);
cms.delete('build');
cms.delete('profiles');
cms.setIn(['ports', 0], '${CMS_PORT:-127.0.0.1:9100}:9100');
const envKey = cms.items.find(({ key }) => key.value === 'environment').key;
envKey.commentBefore = envKey.commentBefore?.replace(' --profile cms', '');
const env = cms.get('environment');
// A binary release starts with a blank site. Never mount a local checkout as sample data.
env.set('CMS_SEED_CONTENT', 'false');
env.get('CMS_SEED_CONTENT', true).comment = ' 发布版从空站开始，请在后台新建或导入站点';
env.delete('CMS_CONTENT_DIR');
const volumes = cms.get('volumes');
volumes.items = volumes.items.filter(({ value }) => value === 'cms-data:/data');
assert.equal(volumes.items.length, 1);
await writeFile(
  join(docker, 'compose.yaml'),
  config.toString({ lineWidth: 0, flowCollectionPadding: false }),
);

// The CMS can run directly. Ship a whole-site proxy example for TLS terminators.
await writeFile(join(native, 'nginx.conf'), await readFile('deploy/cms.conf'));
const staticConfig = (await readFile('deploy/static.conf', 'utf8'))
  .replace('listen 80;', 'listen 127.0.0.1:9002;')
  .replace('root /usr/share/nginx/html;', 'root /opt/quillstack-static/html;');
assert.ok(
  staticConfig.includes('127.0.0.1:9002;') && staticConfig.includes('/opt/quillstack-static/html;'),
);
await writeFile(join(stat, 'nginx.conf'), staticConfig);
