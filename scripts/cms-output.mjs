import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { directoryExists, stageRelease } from './stage-release.mjs';

const required = ['admin/index.html', 'assets/admin.js', 'assets/reader.js', 'assets/site.css', 'assets/reader.css', 'assets/admin.css', 'favicon.ico'];
// Recognize the two old entry files only in an existing installation so
// stageRelease can move them into the previous-version backup.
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
  if (complete && (files.has('index.html') || files.has('runtime-config.json'))) {
    throw new Error('CMS 页面和 API 由同一服务提供，构建目录不能包含旧的前端入口或 runtime-config.json');
  }
  return { digest: hash.digest('hex') };
}

export async function buildCmsRelease(project, build, signal) {
  await stageRelease(project, {
    name: 'cms', parent: 'dist', output: 'cms', prefix: 'cms-stage-', signal,
    inspect: parent => snapshot(join(parent, 'cms')),
    async prepare({ candidate }) {
      await build(candidate);
      if (!(await snapshot(candidate, true))) throw new Error('CMS 前端构建产物不完整');
    },
  });
}
