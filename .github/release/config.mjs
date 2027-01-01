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
  ` QuillStack ${VERSION} CMS，保存为 compose.yaml`,
  ' 首装请在同目录的 .env 设置 CMS_ADMIN_TOKEN，可用 openssl rand -hex 32 生成。',
  ' 启动命令   docker compose up -d    → http://127.0.0.1:9100/admin/',
  ' 离线启动   先运行 docker load --input images.tar，再给启动命令加上 --pull never。',
  ' 旧版升级   请先停服，将原数据卷内容复制到本文件旁的 ./data 目录。',
].join('\n');
config.contents.items.unshift(config.createPair('name', 'quillstack-release'));
const services = config.get('services');
assert.deepEqual(services.items.map(({ key }) => key.value), ['cms']);
const cms = services.get('cms');
const build = cms.items.find(({ key }) => key.value === 'build');
build.key.value = 'image';
build.value = config.createNode(IMAGE + ':' + VERSION);
cms.setIn(['ports', 0], '${CMS_PORT:-127.0.0.1:9100}:9100');
cms.deleteIn(['environment', 'CMS_SEED_CONTENT']);
assert.deepEqual(cms.get('volumes').toJSON(), ['./data:/data']);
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
