import assert from 'node:assert/strict';
import test from 'node:test';
import type { Post } from '../api';
import { discardAction, readRevision } from './editor-revision';
import { localTime, publicationDate } from './publication-date';

function original(changes: Partial<Post>): Post {
  return {
    id: 'demo', title: '原文', slug: 'demo', content: '原始正文', draft: false, editVersion: 'v2',
    publishedAt: '2026-01-01T08:00:11.125+08:00', tags: ['原文', '带,逗号'],
    revision: { changes, savedAt: '2026-01-03T12:35:11Z', outdated: false },
  };
}

test('部分修订仅继承已保存的原文，修订本身不能改写标识、版本和发布状态', () => {
  const initial = original({ content: '修订正文', draft: true, id: 'other', editVersion: 'v1', revision: null });
  const loaded = readRevision(initial);
  assert.deepEqual(loaded.post, { ...initial, content: '修订正文' });
  assert.equal(loaded.post.pageTemplate, undefined);
  assert.equal(loaded.tags, '原文，"带,逗号"');
  assert.equal(loaded.date, localTime(initial.publishedAt));
  assert.equal(initial.content, '原始正文');
});

test('修订保留模板、空正文、空标签及同一分钟内不同的秒数和原始时区', () => {
  const publishedAt = '2025-12-31T19:00:54.837-05:00';
  const initial = original({ content: '', pageTemplate: 'docs', tags: [], publishedAt });
  const loaded = readRevision(initial);
  assert.equal(loaded.post.pageTemplate, 'docs');
  assert.equal(loaded.post.content, '');
  assert.equal(loaded.tags, '');
  assert.equal(loaded.date, localTime(initial.publishedAt));
  assert.equal(publicationDate(loaded.post, loaded.date, false, false), publishedAt);
});

test('修订损坏时拒绝替换编辑内容', () => {
  for (const changes of [{ title: null }, { tags: [1] }, { excerpt: 2 }, { publishedAt: 'bad' }, { content: 1 }]) {
    const initial = original({ content: '修订正文', ...changes } as Partial<Post>);
    assert.throws(() => readRevision(initial), /未替换/);
    assert.equal(initial.content, '原始正文');
  }
});

test('仅丢弃已载入且未再编辑的修订时恢复原文，保留其他修改', () => {
  const loaded = readRevision(original({ content: '修订正文', pageTemplate: 'docs' }));
  const current = { ...loaded, immediate: false };
  assert.equal(discardAction(undefined, current), 'serverOnly');
  assert.equal(discardAction(loaded, current), 'restoreOriginal');
  for (const change of [
    { post: { ...loaded.post, content: '继续编辑' } },
    { post: { ...loaded.post, pageTemplate: 'product' as const } },
    { tags: '新标签' }, { date: '2025-06-01T12:34' }, { immediate: true },
  ]) {
    assert.equal(discardAction(loaded, { ...current, ...change }), 'keepEdits');
  }
});
