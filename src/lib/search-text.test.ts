import assert from 'node:assert/strict';
import test from 'node:test';
import { searchText } from './search-text';
import { searchArticles } from './reader';
import cases from './search-cases.json';

test('静态搜索和 CMS 使用相同的可见文本样本', () => {
  for (const [source, expected] of cases) assert.equal(searchText(source), expected);
  const text = '😀'.repeat(85)+'cafe\u0301'+'😀'.repeat(85);
  const articles = [{slug:'first',title:'Test',publishedAt:'2020-01-01T00:00:00Z',content:text}];
  for (const query of ['CAFÉ','cafe\u0301']) {
    const found = searchArticles(articles,query,'relevance');
    assert.equal(found[0].snippet,'…'+'😀'.repeat(72)+'café'+'😀'.repeat(72)+'…');
  }
});
