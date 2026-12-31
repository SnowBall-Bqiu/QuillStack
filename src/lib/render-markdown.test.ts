import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown } from './render-markdown';

test('callouts retain nested Markdown, indentation and shared chapter IDs', () => {
  const { html, headings } = renderMarkdown([
    '## 准备',
    '',
    '> [!TIP]',
    '> ### 准备',
    '>',
    '> 第一段',
    '>',
    '> 第二段',
    '>',
    '> ~~~text',
    '>   indent',
    '> ~~~',
    '>',
    '> @[bilibili](https://www.bilibili.com/video/BVABC123)',
    '',
    '## 准备',
  ].join('\n'));
  assert.deepEqual(headings.map(item => item.id), ['准备', '准备-2', '准备-3']);
  assert.match(html, /data-admonition-icon="tip"/);
  assert.match(html, /<p>第一段<\/p>\s*<p>第二段<\/p>/);
  assert.match(html, /<code class="hljs"> {2}indent<\/code>/);
  assert.match(html, /player\.bilibili\.com\/player\.html\?bvid=BVABC123/);
});

test('tables keep semantic table markup in a scrollable wrapper', () => {
  const { html } = renderMarkdown('| Name | Value |\n| --- | --- |\n| site | QuillStack |');
  assert.match(html, /<div class="article-table"><table>/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<td>QuillStack<\/td>/);
});

test('preview offsets use LF and UTF-16, including after definitions, tabs and repeated paragraphs', () => {
  const source = [
    '## 文档😄', '', '[ref]: /photo.jpg', '', '第一段', '', '第一段', '',
    '\tconst x = 0;', '', '> 引用', '', '1. 甲', '2. 乙', '',
    '表头 | 值', '--- | ---', '名称 | 甲', '', '> [!TIP]', '> ## 文档😄', '', '最后',
  ].join('\n');
  const normal = renderMarkdown(source);
  const mapped = renderMarkdown(source.replace(/\n/g, '\r\n'), undefined, true);
  const anchors = [...mapped.html.matchAll(/<(\w+) data-source-offset="(\d+)"/g)]
    .map(([, tag, offset]) => [tag, Number(offset)]);
  assert.deepEqual(anchors, [
    ['h2', 0], ['p', source.indexOf('第一段')], ['p', source.lastIndexOf('第一段')],
    ['div', source.indexOf('\t')], ['blockquote', source.indexOf('> 引用')], ['p', source.indexOf('引用')],
    ['ol', source.indexOf('1.')], ['li', source.indexOf('1.')], ['li', source.indexOf('2.')],
    ['div', source.indexOf('表头')], ['div', source.indexOf('> [!TIP]')], ['p', source.indexOf('最后')],
  ]);
  assert.doesNotMatch(normal.html, /data-source-offset/);
  assert.equal(mapped.html.replace(/ data-source-offset="\d+"/g, ''), normal.html);
  assert.deepEqual(mapped.headings, normal.headings);
});

test('preview locates each image in long paragraphs, HTML blocks, lists and quotes', () => {
  const source = [
    '图示💡', '![图](a.png)', '![图](a.png)', '行内代码 `![图](a.png)`',
    '<img src="a.png">', '[![图](a.png)](/ref)', '', '<img src="a.png">', '<img src="a.png">', '',
    '1. 项目', '   ![图](a.png)', '   ![图](a.png)', '', '> ![图](a.png)', '> ![图](a.png)',
  ].join('\n');
  const { html } = renderMarkdown(source, undefined, true);
  const expected = [...source.matchAll(/!\[图\]|<img/g)]
    .filter(({ index }) => source[index - 1] !== '`')
    .map(({ index }) => index);
  assert.deepEqual([...html.matchAll(/<img data-source-offset="(\d+)"/g)].map(m => Number(m[1])), expected);
  assert.equal(html.replace(/ data-source-offset="\d+"/g, ''), renderMarkdown(source).html);
});
