import { strict as assert } from 'node:assert';
import test from 'node:test';
import { builtinPlugins, createMarkdownRenderer, renderMarkdown } from './render-markdown';
import { defineMarkdownPlugin } from './markdown-plugins';
import { mediaSource, playerKind, playerMarkdown } from './media-embed';

test('local Markdown plugins are ordered, isolated and composable', () => {
  const plugin = defineMarkdownPlugin({
    name: 'demo',
    highlight: (_: string, language: string) =>
      language === 'demo' ? '<b>trusted</b>' : undefined,
  });
  const extra = createMarkdownRenderer([...builtinPlugins, plugin]);
  const source = ['~~~demo', '<code>', '~~~'].join('\n');
  assert.match(extra(source).html, /<b>trusted<\/b>/);
  assert.doesNotMatch(renderMarkdown(source).html, /trusted/);
  assert.throws(() => createMarkdownRenderer([plugin, plugin]), /重复/);
  assert.match(createMarkdownRenderer([])(source).html, /&lt;code&gt;/);
});

test('math expressions and ordinary prices survive Markdown and preview rendering', () => {
  const source =
    '## Formula\n\n$5 and $8\n\n$x^2$ and \\(\\sqrt{2}\\)\n\n$$\n\\frac{a}{b} < 1\n$$\n\n~~~\n$y^2$\n~~~';
  for (const preview of [false, true]) {
    const { html, headings } = renderMarkdown(source, undefined, preview);
    assert.equal(headings.length, 1);
    assert.equal((html.match(/data-tex="inline"/g) ?? []).length, 2);
    assert.equal((html.match(/data-tex="display"/g) ?? []).length, 1);
    assert.match(html, /&lt; 1/);
    assert.match(html, /\$5 and \$8/);
    assert.match(html, /\$y\^2\$/);
  }
});

test('media extensions recognize safe links and keep fenced examples inert', () => {
  for (const ext of ['mp4', 'webm', 'avi', 'mov', 'mkv']) {
    assert.equal(mediaSource('/files/demo.' + ext, 'video'), '/files/demo.' + ext);
  }
  const video = playerMarkdown('/files/课 程(1).mp4', 'video', '示例');
  const audio = playerMarkdown('https://cdn.example/a.mp3?t=2&q=3', 'audio');
  for (const preview of [false, true]) {
    const { html } = renderMarkdown(
      [video, audio, '~~~', audio, '~~~'].join('\n'),
      undefined,
      preview,
    );
    assert.match(html, /<video controls preload="none" playsinline/);
    assert.match(html, /课%20程%281%29.mp4/);
    assert.equal((html.match(/<audio /g) ?? []).length, 1);
    assert.match(html, /t=2&amp;q=3/);
    assert.doesNotMatch(html, /autoplay/);
  }
  for (const url of [
    'javascript:alert(1)',
    '//cdn.test/a.mp3',
    '/files/%2e%2e/probe.mp3',
    '/files/movie.mp4',
    'https://a:b@cdn.test/name.mp3',
  ]) {
    assert.equal(mediaSource(url, 'audio'), undefined);
    assert.doesNotMatch(renderMarkdown('@[audio](' + url + ')').html, /<(audio|a) /);
  }
});

test('raw HTML code retains TeX delimiters without switching off adjacent math', () => {
  for (const preview of [false, true]) {
    const source = '示例 <code>$x^2$</code> <code>\\(x\\)</code> <code>$</code> 实际 $x^2$';
    const { html } = renderMarkdown(source, undefined, preview);
    assert.match(html, /<code>\$x\^2\$<\/code>/);
    assert.ok(html.includes('<code>\\(x\\)</code>'));
    assert.ok(html.includes('<code>$</code>'));
    assert.equal((html.match(/data-tex="inline"/g) ?? []).length, 1);
  }
});

test('encoded filename punctuation cannot split the file extension from its path', () => {
  for (const url of ['/files/test%23a.mp4?t=1', '/files/lesson%3F1.MP4#t=5']) {
    assert.equal(playerKind(url), 'video');
    assert.equal(mediaSource(url, 'video'), url);
    for (const preview of [false, true]) {
      const { html } = renderMarkdown(playerMarkdown(url, 'video'), undefined, preview);
      assert.ok(html.includes('src="' + url + '"'));
    }
  }
  for (const url of ['/files/demo.mp4%23note.txt', '/files/demo.mp4%3Fpart.txt']) {
    assert.equal(playerKind(url), undefined);
    assert.equal(mediaSource(url, 'video'), undefined);
  }
});
