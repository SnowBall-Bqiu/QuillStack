import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { buildCmsRelease } from './cms-output.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !['--target=cms', '--target=static'].includes(args[0]))) {
  console.error('用法 npm run build [-- --target=cms|--target=static]');
  process.exit(2);
}

if (args[0] === '--target=cms') {
  const abort = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => abort.abort());
  await buildCmsRelease(process.cwd(), buildCMS, abort.signal);
} else {
  // Pass the same cut-off to every generator and to Next's worker processes.
  const command = process.env.npm_execpath ? process.execPath : 'npm';
  const result = spawnSync(command, [...(process.env.npm_execpath ? [process.env.npm_execpath] : []), 'run', 'build:static'], {
    stdio: 'inherit', env: { ...process.env, QS_NEXT_MODE: 'static', QS_BUILD_TIME: new Date().toISOString() },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

async function buildCMS(destination) {
  const { build } = await import('esbuild');
  const { default: postcss } = await import('postcss');
  const { default: tailwind } = await import('tailwindcss');
  const root = relative(process.cwd(), destination).split(sep).join('/');
  await mkdir(root + '/admin', { recursive: true });
  const result = await build({
    entryPoints: { reader: 'cms-web/reader.tsx', admin: 'cms-web/admin/index.tsx' },
    bundle: true, splitting: true, outdir: root + '/assets', chunkNames: '[name]-[hash]',
    jsx: 'automatic', format: 'esm', platform: 'browser', target: 'es2020',
    minify: true, metafile: true, logLevel: 'info',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const forbidden = Object.keys(result.metafile.inputs).filter(path =>
    /^(?:content\/|src\/lib\/(?:config|data|content-config)\.ts|node_modules\/next\/)/.test(path));
  if (forbidden.length) throw new Error('CMS 存在静态入口依赖 ' + forbidden.join(', '));
  const from = 'src/app/globals.css';
  const sheet = await postcss([tailwind('cms-web/tailwind.config.ts')]).process(await readFile(from, 'utf8'), { from });
  await writeFile(root + '/assets/site.css', sheet.css);
  await copyFile('src/app/site-icon.ico', root + '/favicon.ico');
  await copyFile('cms-web/runtime-config.json', root + '/runtime-config.json');
  for (const page of ['reader', 'admin']) {
    const admin = page === 'admin';
    const body = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${admin ? '<meta name="robots" content="noindex,nofollow">' : ''}
<title>${admin ? '站点管理 · QuillStack' : 'QuillStack'}</title>
<link rel="stylesheet" href="/assets/site.css">
${result.metafile.outputs[root + '/assets/' + page + '.css'] ? '<link rel="stylesheet" href="/assets/' + page + '.css">' : ''}
</head>
<body><div id="app" role="presentation"></div><noscript>请启用 JavaScript 访问此站点。</noscript>
<script type="module" src="/assets/${page}.js"></script></body></html>`;
    await writeFile(root + (admin ? '/admin/index.html' : '/index.html'), body);
  }
}
