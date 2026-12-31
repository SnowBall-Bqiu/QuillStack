import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTags, parseTags } from './tag-input';

test('标签在回填、修改和保存之间保留分隔符与引号', () => {
  const tags = ['NY, USA', '甲，乙', 'original', '"",a', 'a"b', 'AI', 'ai'];
  assert.deepEqual(parseTags(formatTags(tags)), tags);
  assert.deepEqual(parseTags(formatTags(tags) + ', 新的，AI'), [...tags, '新的']);
  assert.deepEqual(parseTags('  book  ,book， ,中文'), ['book', '中文']);
  assert.throws(() => parseTags('"NY, USA'));
  assert.throws(() => parseTags('"NY, USA"extra'));
});
