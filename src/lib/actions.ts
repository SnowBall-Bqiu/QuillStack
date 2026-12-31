// Local CLI / Node API only. Do not expose filesystem writes as browser actions.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Document, parse, parseDocument } from 'yaml';
import { resolveArticleContentPath } from './article-content';
import { parseConfigSource } from './content-config';
import { siteDocSchema, isoDateTimeSchema } from './types';

export type PublicationChange = {
  key: string;
  status: 'draft' | 'scheduled' | 'published';
  at?: string;
  page?: boolean;
  dryRun?: boolean;
};

// Both commands edit the original YAML tree so comments and formatting survive.
// Aliases can silently modify a second field when a list or scalar is edited.
export function serializePublicationIndex(source: string, doc: Document, expected: unknown) {
  let next = doc.toString({ lineWidth: 0 });
  if (source.startsWith('\uFEFF') && !next.startsWith('\uFEFF')) next = '\uFEFF' + next;
  if (source.includes('\r\n')) next = next.replace(/\r?\n/g, '\r\n');
  if (!isDeepStrictEqual(parse(next), expected))
    throw new Error('无法无损更新文章索引，请手动检查引用');
  parseConfigSource('sitedoc.yaml', next, siteDocSchema);
  return next;
}

export function preparePublication(source: string, change: PublicationChange, now = Date.now()) {
  const group = change.page ? 'pages' : 'articles';
  const parsed = parseConfigSource('sitedoc.yaml', source, siteDocSchema);
  const entries = parsed[group] ?? [];
  const found = entries.filter((a) => a.id === change.key || a.slug === change.key);
  if (found.length !== 1) throw new Error('未找到唯一的内容，请检查 ID、slug 和内容类型');
  const article = found[0];
  const index = entries.indexOf(article);
  const { status, at } = change;
  if (!['draft', 'scheduled', 'published'].includes(status)) throw new Error('状态无效');
  if (status === 'draft' && at !== undefined) throw new Error('转为草稿时请勿指定发布时间');
  const valid = at === undefined ? undefined : isoDateTimeSchema.safeParse(at);
  if (valid && !valid.success) throw new Error('发布时间需为带时区的 ISO 8601 时间');
  if (status === 'scheduled' && (!valid || Date.parse(valid.data) <= now))
    throw new Error('定时发布需要未来时间');
  if (status === 'published' && valid && Date.parse(valid.data) > now)
    throw new Error('未来时间请使用 scheduled');
  const instant =
    valid?.data ??
    (status === 'published' && Date.parse(article.publishedAt) > now
      ? new Date(now).toISOString()
      : undefined);
  const patch = { status, draft: status === 'draft', ...(instant ? { publishedAt: instant } : {}) };
  const doc = parseDocument(source);
  const original = doc.toJS();
  const expected = structuredClone(original);
  expected[group][index] = { ...expected[group][index], ...patch };
  let next = source;
  if (!isDeepStrictEqual(original, expected)) {
    for (const [field, value] of Object.entries(patch)) doc.setIn([group, index, field], value);
    next = serializePublicationIndex(source, doc, expected);
  }
  return { next, article: { ...article, ...patch }, changed: source !== next };
}

// Stage the entire replacement before creating or checking the body. A failed
// write must release the lock and remove only the temporary file we opened.
export async function writePublicationIndex(
  index: string,
  source: string,
  next: string,
  work: (commit: () => Promise<void>) => Promise<void>,
) {
  await withPublicationLock(index, source, async (mode) => {
    const temp = index + '.' + randomUUID() + '.tmp';
    const file = await open(temp, 'wx', mode);
    try {
      try {
        await file.writeFile(next);
        await file.sync();
      } finally {
        await file.close();
      }
      await work(async () => {
        await indexInfo(index);
        if ((await readFile(index, 'utf8')) !== source)
          throw new Error('索引已被其他程序修改，请重试');
        await rename(temp, index);
      });
    } finally {
      await rm(temp, { force: true });
    }
  });
}

async function indexInfo(index: string) {
  if (path.relative(index, await realpath(index))) throw new Error('文章索引不能使用链接');
  const info = await lstat(index);
  if (!info.isFile() || info.nlink !== 1) throw new Error('请选择独立的文章索引文件');
  return info;
}

// Both draft creation and publication replace the same YAML document. Hold
// the same exclusive lock from the first write through the final rename.
export async function withPublicationLock(
  index: string,
  source: string,
  work: (mode: number) => Promise<void>,
) {
  const info = await indexInfo(index);
  const lock = index + '.publish-lock';
  const writer = await open(lock, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') throw new Error('文章索引已锁定，请确认其他写入已完成后重试');
    throw error;
  });
  try {
    if ((await readFile(index, 'utf8')) !== source) throw new Error('文章索引已更新，请重试');
    await work(info.mode & 0o777);
  } finally {
    await writer.close();
    await rm(lock, { force: true });
  }
}

// Refuse symbolic links, concurrent writers, missing bodies and empty public
// posts. Check the index again immediately before an atomic replacement.
export async function changePublication(change: PublicationChange, project = process.cwd()) {
  const root = await realpath(project);
  const index = path.resolve(root, 'content', 'sitedoc.yaml');
  await indexInfo(index);
  const source = await readFile(index, 'utf8');
  const { next, article, changed } = preparePublication(source, change);
  const checkBody = async () => {
    if (change.status === 'draft') return;
    const file = resolveArticleContentPath(article.contentPath, root);
    if (
      path.relative(file, await realpath(file)) ||
      !(await stat(file)).isFile() ||
      !(await readFile(file, 'utf8')).trim()
    ) {
      throw new Error('正文为空或链接无效，未更改发布状态');
    }
  };
  if (changed && !change.dryRun) {
    await writePublicationIndex(index, source, next, async (commit) => {
      await checkBody();
      await commit();
    });
  } else await checkBody();
  return {
    id: article.id,
    status: article.status,
    publishedAt: article.publishedAt,
    changed,
    written: changed && !change.dryRun,
  };
}

// Build and verify the deployable directory. Uploads remain the responsibility
// of the selected hosting workflow. A non-zero build status never reports success.
export async function publishSiteAction(project = process.cwd(), incremental = false) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('请使用 npm run publish:site 调用发布构建');
  const result = spawnSync(
    process.execPath,
    [npm, 'run', incremental ? 'build:incremental' : 'build'],
    {
      cwd: project,
      stdio: 'inherit',
      env: process.env,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('发布构建或路由校验失败');
  const directory = path.resolve(project, 'out');
  for (const file of ['index.html', '404.html', 'search-index.json']) {
    const info = await stat(path.join(directory, file));
    if (!info.isFile() || !info.size) throw new Error('构建缺少 ' + file);
  }
  return { success: true, directory, message: '静态文件已生成并通过构建校验，尚未上传。' };
}
