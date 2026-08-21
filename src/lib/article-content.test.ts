import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveArticleContentPath } from './article-content';

test('resolves legacy paths relative to content/posts', () => {
  const projectRoot = path.resolve('test-project');

  assert.equal(
    resolveArticleContentPath('2026/article.md', projectRoot),
    path.join(projectRoot, 'content', 'posts', '2026', 'article.md')
  );
  assert.equal(
    resolveArticleContentPath('old/2025/中文文件 [纯水].md', projectRoot),
    path.join(projectRoot, 'content', 'posts', 'old', '2025', '中文文件 [纯水].md')
  );
});

test('resolves content-prefixed paths from the project root', () => {
  const projectRoot = path.resolve('test-project');

  assert.equal(
    resolveArticleContentPath('content/doc/2026/中文文章.md', projectRoot),
    path.join(projectRoot, 'content', 'doc', '2026', '中文文章.md')
  );
  assert.equal(
    resolveArticleContentPath('content/posts/中文文章.md', projectRoot),
    path.join(projectRoot, 'content', 'posts', '中文文章.md')
  );
  assert.equal(
    resolveArticleContentPath('content\\doc\\old\\中文文章.md', projectRoot),
    path.join(projectRoot, 'content', 'doc', 'old', '中文文章.md')
  );
});

test('reads a Markdown file whose path contains Chinese characters', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'quillstack-content-'));
  const markdownPath = path.join(projectRoot, 'content', 'doc', '2026', '中文文件 [测试].md');

  try {
    await mkdir(path.dirname(markdownPath), { recursive: true });
    await writeFile(markdownPath, '# 中文正文', 'utf-8');

    const resolvedPath = resolveArticleContentPath(
      'content/doc/2026/中文文件 [测试].md',
      projectRoot
    );
    assert.equal(await readFile(resolvedPath, 'utf-8'), '# 中文正文');
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test('rejects absolute paths and traversal outside content', () => {
  const projectRoot = path.resolve('test-project');

  for (const invalidPath of [
    path.resolve(projectRoot, 'outside.md'),
    'C:\\outside\\article.md',
    '../../outside.md',
    'content/../outside.md',
    'content/doc/article.txt',
    'content/doc/CON.md',
    'content/doc/trailing. /article.md',
  ]) {
    assert.throws(
      () => resolveArticleContentPath(invalidPath, projectRoot),
      /contentPath/
    );
  }
});
