import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';

const [native, docker, stat] = process.argv.slice(2);
const { VERSION, IMAGE } = process.env;
assert.match(VERSION, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,70}$/);
assert.match(IMAGE, /^ghcr\.io\/[a-z0-9-]+\/[a-z0-9_.-]+$/);

const config = parse(await readFile('docker-compose.yml', 'utf8'));
config.name = 'quillstack-release';
for (const service of Object.values(config.services)) {
  const [, component] = /^quillstack-(static|web|api|template):local$/.exec(service.image);
  service.image = IMAGE + ':' + component + '-' + VERSION;
  delete service.build;
}
const { static: website, web, api } = config.services;
website.ports = ['${STATIC_PORT:-127.0.0.1:9002}:80'];
web.ports = ['${CMS_PORT:-127.0.0.1:9100}:80'];
api.environment.CMS_SITE_URL = '${CMS_SITE_URL:-http://127.0.0.1:9100}';
// A binary release starts with a blank site. Never mount a local checkout as sample data.
api.environment.CMS_SEED_CONTENT = 'false';
delete api.environment.CMS_CONTENT_DIR;
api.volumes = ['cms-data:/data', 'templates:/templates:ro'];
await writeFile(join(docker, 'compose.yaml'), stringify(config, { lineWidth: 0 }));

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
