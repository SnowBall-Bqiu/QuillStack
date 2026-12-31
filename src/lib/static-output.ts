import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { stageRelease } from '../../scripts/stage-release.mjs';
import { checkGeneratedFiles, exportSnapshot, staticInputs } from './static-build';

// The build driver supplies just the name returned by mkdtemp, never a path.
// Never let an environment variable direct Next's export cleanup elsewhere.
export function staticOutputDirectory(stage = process.env.QS_EXPORT_STAGE) {
  if (stage === undefined) return 'out';
  if (!/^export-[A-Za-z0-9]{6}$/.test(stage)) throw new Error('静态构建临时目录无效');
  return '_qs/' + stage + '/out';
}

async function currentOutput(root: string) {
  const output = await exportSnapshot(root);
  if (!output) return;
  const names = await readdir(path.join(root, 'out'));
  // Older generator commands sometimes created out/ with only these feeds.
  if (names.every((name) => ['rss.xml', 'sitemap.xml'].includes(name) && output.names.includes('out/' + name)))
    return output;
  const next = output.names.some((name) => name.startsWith('out/_next/static/'));
  if (next && output.names.includes('out/search-index.json')) return output;
  // Damaged exports may have lost their entire _next/ tree.
  for (const file of ['out/index.html', 'out/404.html']) {
    if (output.names.includes(file) && (await readFile(path.join(root, file), 'utf8')).includes('/_next/static/'))
      return output;
  }
  throw new Error('out 不是可识别的静态导出，请先检查并另存该目录');
}

// Never give Next the live directory. Only the final two renames interrupt
// access to out/. Keep one checksummed previous release outside the web root.
export async function stageStaticBuild(
  project: string,
  at: number,
  build: (stage: string) => Promise<void>,
  expectedInputs?: string,
  signal?: AbortSignal,
) {
  await stageRelease(project, {
    name: 'static', output: 'out', prefix: 'export-', signal,
    inspect: currentOutput, inspectBackup: exportSnapshot,
    async prepare({ root, stage, candidate }: { root: string; stage: string; candidate: string }) {
      const inputs = await staticInputs(root, at);
      if (expectedInputs && inputs !== expectedInputs) throw new Error('增量校验后输入已变更，请重新构建');
      await checkGeneratedFiles(root);
      await build(path.basename(stage));
      const ready = await exportSnapshot(stage);
      for (const name of ['index.html', '404.html', 'search-index.json']) {
        if (!ready?.names.includes('out/' + name) || !(await lstat(path.join(candidate, name))).size)
          throw new Error('静态构建产物不完整，已保留现有 out');
      }
      if (inputs !== await staticInputs(root, at)) throw new Error('构建期间输入已变更，已保留现有 out');
    },
  });
}
