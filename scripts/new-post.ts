import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { parseDocument } from 'yaml';
import { serializePublicationIndex, writePublicationIndex } from '../src/lib/actions';
import { resolveArticleContentPath } from '../src/lib/article-content';
import { loadSiteSettings, parseConfigSource } from '../src/lib/content-config';
import { defaultSlug, errorMessage } from '../src/lib/utils';
import { siteDocSchema } from '../src/lib/types';

async function main() {
  const { values } = parseArgs({
    options: {
      title: { type: 'string' }, slug: { type: 'string' },
      id: { type: 'string' }, category: { type: 'string' },
    },
  });
  const title = values.title?.trim();
  if (!title) throw new Error('用法 npm run new:post -- --title "标题" [--slug my-post] [--id 42] [--category tech]');
  const id = values.id ?? randomUUID();
  const slug = values.slug ?? defaultSlug(title,id);
  const settings = await loadSiteSettings();
  if (values.category && !settings.categories.some((category) => category.id === values.category)) {
    throw new Error('找不到分类 ' + values.category);
  }
  const root = await realpath(process.cwd());
  const filename = path.join(root, 'content', 'sitedoc.yaml');
  const original = await readFile(filename, 'utf8');
  parseConfigSource('sitedoc.yaml', original, siteDocSchema);
  const document = parseDocument(original);
  const now = new Date().toISOString();
  const contentPath = `content/doc/${now.slice(0, 4)}/${id}.md`;
  const draft = {
    id, slug, title, draft: true, contentPath, publishedAt: now, excerpt: '', tags: [],
    ...(values.category ? { categoryId: values.category } : {}),
  };
  const expected = document.toJS();
  expected.articles = [...expected.articles, draft];
  document.addIn(['articles'], draft);
  const next = serializePublicationIndex(original, document, expected);

  // Prepare both files before replacing the index. Never overwrite an existing body.
  const markdown = resolveArticleContentPath(contentPath, root);
  await writePublicationIndex(filename, original, next, async (commit) => {
    const folder = path.dirname(markdown);
    // Check content/doc before creating a year directory underneath it.
    for (const directory of [path.dirname(folder), folder]) {
      await mkdir(directory, { recursive: true });
      if (path.relative(directory, await realpath(directory))) throw new Error('草稿目录不能使用链接');
    }
    const file = await open(markdown, 'wx');
    let created: BigIntStats | undefined;
    try {
      try {
        created = await file.stat({ bigint: true });
        await file.writeFile('\n');
        await file.sync();
      } finally {
        await file.close();
      }
      await commit();
    } catch (error) {
      // A concurrent editor may have replaced or filled the new draft already.
      const current = await lstat(markdown, { bigint: true }).catch(() => undefined);
      if (created && current?.dev === created.dev && current.ino === created.ino &&
          current.isFile() && current.size <= 1 && ['', '\n'].includes(await readFile(markdown, 'utf8'))) {
        await rm(markdown, { force: true });
      }
      throw error;
    }
  });
  console.log(`已创建草稿 ${contentPath}\n本地预览 npm run preview:draft -- ${slug}`);
}

main().catch((error) => {
  console.error('创建草稿失败', errorMessage(error));
  process.exitCode = 1;
});
