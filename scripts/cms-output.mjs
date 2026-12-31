import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { directoryExists, stageRelease } from './stage-release.mjs';

const required = ['index.html', 'admin/index.html', 'assets/admin.js', 'assets/reader.js', 'assets/site.css', 'runtime-config.json'];
const generated = /^(?:index\.html|admin\/index\.html|runtime-config\.json|favicon\.ico|assets\/[\w.-]+\.(?:css|js))$/;

async function snapshot(root, complete = false) {
  if (!(await directoryExists(root))) return;
  const hash = createHash('sha256');
  const files = new Map();
  async function inspect(prefix) {
    for (const entry of (await readdir(join(root, prefix))).sort()) {
      const name = prefix + entry;
      const path = join(root, name);
      const info = await lstat(path);
      hash.update(JSON.stringify([name, info.size]));
      if (info.isDirectory() && (name === 'admin' || name === 'assets')) {
        await inspect(name + '/');
      } else if (info.isFile() && generated.test(name)) {
        const bytes = await readFile(path);
        hash.update(bytes);
        files.set(name, bytes);
      } else {
        throw new Error('CMS 输出包含链接或额外文件，请先另存并移开 ' + path);
      }
    }
  }
  await inspect('');
  if (complete && required.some(name => !files.get(name)?.length)) throw new Error('CMS 前端构建产物不完整');
  return { digest: hash.digest('hex'), runtime: files.get('runtime-config.json') };
}

const defaults = { siteUrl: '/', apiBaseUrl: '/' };
function runtime(bytes) {
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    for (const key of Object.keys(defaults)) {
      const raw = typeof value[key] === 'string' && value[key].trim();
      if (!raw || /[?#\\\s\x00-\x1f\x7f]/.test(raw) || /^https?:(?!\/\/[^/])|^\/\/\//i.test(raw)) throw new Error();
      const url = new URL(raw, 'https://example.invalid');
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error();
    }
    return value;
  } catch {
    throw new Error('请检查 CMS 的 runtime-config.json 文件格式与公开地址');
  }
}

export async function buildCmsRelease(project, build, signal) {
  await stageRelease(project, {
    name: 'cms', parent: 'dist', output: 'cms', prefix: 'cms-stage-', signal,
    inspect: parent => snapshot(join(parent, 'cms')),
    async prepare({ candidate, old }) {
      await build(candidate);
      const next = runtime((await snapshot(candidate, true)).runtime);
      if (!old?.runtime) return;
      const current = runtime(old.runtime);
      if (isDeepStrictEqual(current, defaults) || isDeepStrictEqual(current, next)) return;
      if (!isDeepStrictEqual(next, defaults))
        throw new Error('源码与现有 CMS 运行配置不同，请核对两份 runtime-config.json 后重试');
      await writeFile(join(candidate, 'runtime-config.json'), old.runtime);
      console.log('已保留 dist/cms/runtime-config.json 中的自定义运行配置');
    },
  });
}
