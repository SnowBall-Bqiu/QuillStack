import { readFile, readdir, realpath, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { directoryExists } from './stage-release.mjs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { strToU8, zipSync } from 'fflate';

const project = fileURLToPath(new URL('../', import.meta.url));
const entries = [
  'LICENSE', 'package-lock.json', 'next-env.d.ts', 'next.config.ts', 'postcss.config.mjs',
  'tailwind.config.ts', 'tsconfig.json', 'src/app/site-icon.ico', 'src/app/globals.css',
  'scripts/validate-content-config.ts', 'scripts/generate-rss.ts', 'scripts/generate-sitemap.ts',
  'scripts/generate-search.ts', 'scripts/generate-og.tsx', 'scripts/cleanup-article-route-sentinels.ts',
  'scripts/verify-deployment.mjs', 'scripts/verify-article-routes.ts', 'scripts/new-post.ts', 'scripts/preview-draft.ts', 'scripts/preview.mjs',
  'scripts/generate-static.mjs', 'eslint.config.mjs', 'scripts/incremental.ts', 'scripts/publication.ts', 'src/lib/public-api.ts',
];

// The exported project has no CMS target or runtime, but all build steps need
// the same instant, even when a scheduled publication falls mid-build.
const staticBuild = `import { spawnSync } from 'node:child_process';
// 设定环境变量 QS_OFFLINE_OG=1 可跳过远程头像和字体，直接使用系统字体生成分享图。
const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'build:static'], {
  env: { ...process.env, QS_NEXT_MODE:'static', QS_BUILD_TIME: new Date().toISOString() }, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
`;

async function collectRoutes(root, dir, files) {
  for (const item of await readdir(path.join(root, dir), { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.name.startsWith('_')) continue;
    const name = dir + '/' + item.name;
    if (item.isDirectory()) await collectRoutes(root, name, files);
    else if (item.isFile() && /^(layout|page|not-found|error|loading|template)\.tsx$/.test(item.name)) files.add(name);
  }
}

export async function buildTemplate(base = project) {
  const root = await realpath(base);
  const archive = Object.create(null);
  const files = new Set(entries);
  await collectRoutes(root, 'src/app', files);
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const scripts = {};
  for (const key of ['predev', 'dev', 'start', 'new:post', 'preview:draft', 'build:static', 'build:search', 'build:sitemap', 'build:rss',
    'build:og', 'build:incremental', 'post:status', 'publish:site', 'validate:config', 'cleanup:routes', 'verify:routes', 'verify:deployment', 'typecheck']) {
    if (!pkg.scripts[key]) throw new Error('缺少静态构建命令 ' + key);
    scripts[key] = pkg.scripts[key];
  }
  scripts.build = 'node scripts/build.mjs';
  scripts.typecheck = pkg.scripts['typecheck:static'] || 'tsc --noEmit';
  const { name, version, license, dependencies, devDependencies, overrides } = pkg;
  archive['package.json'] = strToU8(JSON.stringify({
    name, version, private: true, license, scripts, dependencies, devDependencies, overrides,
  }, null, 2) + '\n');
  archive['VERSION'] = strToU8(version + '\n');
  archive['scripts/build.mjs'] = strToU8(staticBuild);
  archive['.gitignore'] = strToU8('node_modules/\n.next/\nout/\n_qs/\n.env*\n*.tsbuildinfo\npublic/og/\npublic/_qs-images/\npublic/search-index.json\npublic/rss.xml\npublic/sitemap.xml\n');

  // Only follow source imports reachable from a static entry point. This also
  // follows type-only imports without including unrelated scripts or local files.
  for (const name of files) {
    const absolute = path.join(root, name);
    if (path.relative(root, await realpath(absolute)) !== path.normalize(name)) {
      throw new Error('不打包链接或越界文件 ' + name);
    }
    const bytes = await readFile(absolute);
    // Next adds a path to the local routes declaration after a build. Neither
    // .next nor .next-isr is part of the portable project.
    archive[name] = name === 'next-env.d.ts'
      ? strToU8(bytes.toString('utf8').replace(/^\/\/\/ <reference path="\.\/\.next(?:-isr)?\/types\/routes\.d\.ts" \/>\r?\n/gm, ''))
      : bytes;
    if (!/\.(?:tsx?|mjs)$/.test(name)) continue;
    for (const item of ts.preProcessFile(bytes.toString('utf8'), true, true).importedFiles) {
      const specifier = item.fileName;
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) continue;
      const target = specifier.startsWith('@/')
        ? path.posix.normalize('src/' + specifier.slice(2))
        : path.posix.join(path.posix.dirname(name), specifier);
      const file = ['','.ts','.tsx','/index.ts','/index.tsx']
        .map((suffix) => target + suffix)
        .find((candidate) => /\.(?:tsx?|css|mjs)$/.test(candidate) && existsSync(path.join(root, candidate)));
      if (!file || !/^(?:src|scripts)\//.test(file) || /(?:^|\/)\.|\.test\./.test(file)) {
        throw new Error('未识别的静态项目依赖 ' + specifier + ' (' + name + ')');
      }
      files.add(file);
    }
  }
  // NTFS and Linux return route entries in different orders. Stabilize the
  // central directory as well as the file contents and timestamps.
  const ordered = Object.fromEntries(Object.keys(archive).sort().map(name => [name, archive[name]]));
  return zipSync(ordered, { level: 6, mtime: new Date(2000, 0, 1) });
}

// The manual API deployment reads this path while the next template is built.
// A failed write or a reader holding an open handle must leave the old ZIP intact.
export async function installTemplate(project, zip) {
  const work = path.join(project, '_qs');
  if (!await directoryExists(work)) await mkdir(work, { recursive: true });
  const temp = path.join(work, 'template-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, zip, { flag: 'wx', flush: true });
    await rename(temp, path.join(work, 'template.zip'));
  } finally {
    await rm(temp, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const zip = await buildTemplate();
  await installTemplate(project, zip);
  console.log('静态项目模板已生成 _qs/template.zip (' + zip.length + ' bytes)');
}
