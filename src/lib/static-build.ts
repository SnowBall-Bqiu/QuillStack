import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { directoryExists } from '../../scripts/stage-release.mjs';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseConfigSource } from './content-config';
import { publishedArticles } from './publication';
import { siteDocSchema } from './types';
import { mapBounded } from './file-cache';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Only the exact names owned by the generators may change during a build.
// Authors can also put their own covers in either image directory.
const derived =
  /^public\/(?:_qs-images\/[a-f0-9]{24}-\d+\.webp|og\/(?:home|default|(?:article|category)-[^/]+)\.jpg|search-index\.json|rss\.xml|sitemap\.xml|favicon\.ico)$/;

export { directoryExists };

async function files(root: string, dir: string): Promise<string[]> {
  if (!dir.includes('/') && !(await directoryExists(path.join(root, dir)))) return [];
  const names: string[] = [];
  const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    const name = dir + '/' + entry.name;
    if (entry.isDirectory()) names.push(...(await files(root, name)));
    else if (entry.isFile()) names.push(name);
    else throw new Error('静态构建不跟随链接，请检查 ' + name);
  }
  return names;
}

async function manifest(root: string, names: string[]) {
  return hash(
    await mapBounded(names.sort(), 8, async (name) => {
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(path.join(root, name))) digest.update(chunk);
      return [name, digest.digest('hex')];
    }),
  );
}

// The digest contains no raw configuration, paths, publication titles or
// credentials. Including the visible set invalidates the cache on schedule.
export async function staticInputs(
  root: string,
  at: number,
  env: Record<string, string | undefined> = process.env,
) {
  const names = (await readdir(root)).filter((n) =>
    /^(?:package(?:-lock)?\.json|tsconfig\.json|(?:next|tailwind|postcss|eslint)\.config\.[cm]?[jt]s|\.env(?:\..*)?)$/.test(
      n,
    ),
  );
  for (const dir of ['content', 'public', 'static', 'scripts', 'src'])
    names.push(...(await files(root, dir)).filter((n) => !derived.test(n)));
  const source = await readFile(path.join(root, 'content', 'sitedoc.yaml'), 'utf8');
  const doc = parseConfigSource('sitedoc.yaml', source, siteDocSchema);
  const published = [doc.articles, doc.pages ?? []].map((group) =>
    publishedArticles(group, at).map((a) => a.id),
  );
  const variables = Object.keys(env)
    .filter((key) =>
      /^(?:NEXT_PUBLIC_|QS_(?:OFFLINE_OG|OG_CACHE_KEY)$|NODE_ENV$|TZ$|LANG$)/.test(key),
    )
    .sort()
    .map((key) => [key, env[key]]);
  return hash([
    1,
    process.version,
    process.platform,
    process.arch,
    Intl.DateTimeFormat().resolvedOptions(),
    new Date(at).getFullYear(),
    variables,
    published,
    await manifest(root, names),
  ]);
}

async function outputs(root: string) {
  const names = await files(root, 'out');
  if (!['out/index.html', 'out/404.html', 'out/search-index.json'].every((n) => names.includes(n)))
    return;
  names.push(...(await files(root, 'public')).filter((n) => derived.test(n)));
  return manifest(root, names);
}

export async function exportSnapshot(root: string) {
  if (!(await directoryExists(path.join(root, 'out')))) return;
  const names = await files(root, 'out');
  return { names, digest: await manifest(root, names) };
}

// Generators overwrite these files in place. A link, including a hard link,
// could otherwise change a file outside the build or in a previous release.
export async function checkGeneratedFiles(root: string) {
  const names = (await files(root, 'public')).filter((name) => derived.test(name));
  names.push('_qs/images.json', '_qs/og-cache.json');
  await mapBounded(names, 8, async (name) => {
    const info = await lstat(path.join(root, name)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info && (!info.isFile() || info.nlink !== 1))
      throw new Error('构建生成文件不能使用链接：' + name);
  });
}

export async function incrementalBuild(
  root: string,
  run: (iso: string, inputs: string) => Promise<void>,
  clock = Date.now,
) {
  let at = clock();
  const cache = path.join(root, '_qs', 'static-build.json');
  await directoryExists(path.dirname(cache));
  let before = await staticInputs(root, at);
  const saved = await readFile(cache, 'utf8')
    .then((text) => {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    })
    .catch(() => null);
  if (
    saved?.inputs === before &&
    typeof saved?.outputs === 'string' &&
    saved.outputs === (await outputs(root))
  ) {
    // A scheduled release may become due while we verify the output files.
    // Freeze any required rebuild at the instant that invalidated reuse.
    at = clock();
    const checked = await staticInputs(root, at);
    if (before === checked) return { reused: true };
    before = checked;
  }
  await run(new Date(at).toISOString(), before);
  const digest = await outputs(root);
  if (!digest) throw new Error('静态构建产物不完整，请检查 out 目录');
  if (before !== (await staticInputs(root, at)))
    throw new Error('构建期间站点内容或配置发生变化，请重新构建');
  await mkdir(path.dirname(cache), { recursive: true });
  const temporary = cache + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify({ inputs: before, outputs: digest }) + '\n', {
    flag: 'wx',
  });
  try {
    await rename(temporary, cache);
  } finally {
    await rm(temporary, { force: true });
  }
  return { reused: false };
}
