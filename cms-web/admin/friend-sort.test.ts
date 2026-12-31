import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { reorderLinks } from './friend-sort';

const links = Array.from({ length: 15 }, (_, index) => ({
  id: String(index), name: '同名站点', url: 'https://example.org', description: '',
  tags: ['博客'], avatar: '/avatar.png', extra: { index },
}));

test('向前或向后拖动使用最终位置，保留其他友链的相对顺序与扩展字段', () => {
  for (const [from, to] of [[0, 5], [5, 0], [0, 14], [14, 0], [6, 7], [7, 6]]) {
    const result = reorderLinks(links, from, to);
    assert.equal(result[to], links[from]);
    assert.deepEqual(result.filter((_, i) => i !== to), links.filter((_, i) => i !== from));
    assert.deepEqual(reorderLinks(result, to, from), links);
  }
  assert.deepEqual(links.map(link => link.extra.index), Array.from({ length: 15 }, (_, i) => i));
});

test('原位、取消或无效的拖动保留原列表，不触发保存', () => {
  for (const [from, to] of [[1, 1], [3, -1], [0, 15], [-1, 0], [15, 3]]) {
    assert.equal(reorderLinks(links, from, to), links);
  }
});
