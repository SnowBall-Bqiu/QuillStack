import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const build = process.argv.includes('--build');
const dev = process.argv.includes('--dev');
if (build && dev) throw new Error('不能同时执行开发预览和发布构建');
const files = ['sitemap.ts', 'rss.ts', 'search.ts'];
if (!dev) files.push('og.tsx');
const env = {
  ...process.env,
  QS_NEXT_MODE: 'static',
  QS_PUBLIC_ONLY: '1',
  QS_BUILD_TIME: process.env.QS_BUILD_TIME || new Date().toISOString(),
};
const children = new Set();
const cancellation = new AbortController();
function run(args) {
  return new Promise((resolve, reject) => {
    if (process.exitCode) return reject(new Error('静态构建已取消'));
    const child = spawn(process.execPath, args, {
      stdio: 'inherit',
      env,
      windowsHide: true,
    });
    children.add(child);
    child.once('error', reject);
    child.once('close', (code) => {
      children.delete(child);
      if (code === 0) resolve();
      else reject(new Error('静态构建步骤失败 ' + args.at(-1)));
    });
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    cancellation.abort();
    process.exitCode = 1;
    for (const child of children) child.kill(signal);
  });
}
const script = (file) => run(['--import', 'tsx', 'scripts/' + file]);
async function generate() {
  // All writers must finish before Next reads public/ or we release the lock.
  const jobs = await Promise.allSettled(files.map((file) => script('generate-' + file)));
  for (const job of jobs) if (job.status === 'rejected') throw job.reason;
}
try {
  if (build) {
    const { stageStaticBuild } = await import('../src/lib/static-output.ts');
    const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
    await stageStaticBuild(process.cwd(), Date.parse(env.QS_BUILD_TIME), async (stage) => {
      env.QS_EXPORT_STAGE = stage;
      await script('validate-content-config.ts');
      await generate();
      await run([next, 'build']);
      await script('cleanup-article-route-sentinels.ts');
      await script('verify-article-routes.ts');
      if (process.exitCode) throw new Error('静态构建已取消');
    }, process.env.QS_EXPECTED_INPUTS, cancellation.signal);
  } else await generate();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
