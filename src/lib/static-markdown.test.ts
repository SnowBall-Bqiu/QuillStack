import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown } from './render-markdown';
import { staticMarkdown, staticReaderMarkdown } from './static-markdown';

test('static and draft rendering preserve existing media, tasks, math, headings and callouts', () => {
  const text = [
    '# Header',
    '',
    '<img src="https://static.example.org/cover.png" style="zoom: 50%;" />',
    '',
    '![local](/files/p.png)',
    '',
    '- [x] Done',
    '',
    '> [!NOTE]',
    '> **Hello**',
    '',
    '$x^2$',
    '',
    '@[audio](/files/song.wav "Listen")',
    '',
    '@[video](/files/movie.mp4)',
    '',
    '@[bilibili](https://www.bilibili.com/video/BV1xx411c7mZ)',
    '',
    '~~~js',
    'const x = 2',
    '~~~',
  ].join('\n');
  const { html, headings } = renderMarkdown(text, {
    '/files/p.png': { width: 200, height: 100, srcSet: '/_qs-images/p.webp 200w' },
  });
  const clean = staticMarkdown(html);
  assert.ok(clean.includes('id="' + headings[0].id + '"'));
  for (const marker of [
    'zoom:50%',
    'srcset="/_qs-images/p.webp 200w"',
    'disabled',
    'checked',
    'data-admonition-type="note"',
    'data-tex="inline"',
    '<audio controls',
    '<video controls',
    '<iframe src="https://player.bilibili.com/',
    'sandbox=',
    'class="hljs',
  ]) {
    assert.ok(clean.includes(marker), marker);
  }
});
test('imported HTML can keep ordinary links and formatted text without active content', () => {
  const original =
    '<a href="/about" target="_blank">Read</a><p style="display:none" onclick="invalid()">Text</p>' +
    '<style>body{display:none}</style><script>invalid()</script><iframe src="https://example.org/"></iframe>' +
    '<img src="/images/photo.png" style="width:80%;position:fixed" onerror="invalid()">' +
    '<form><input type="text"></form><video src="/files/clip.webm" autoplay controls></video>';
  const clean = staticMarkdown(original);
  assert.match(clean, /href="\/about"/);
  assert.match(clean, /noopener noreferrer/);
  assert.match(clean, /width:80%/);
  assert.match(clean, /Text/);
  assert.doesNotMatch(
    clean,
    /example\.org|onerror|onclick|display|position|<script|<style|<iframe|<form|autoplay|type="text"/,
  );
});

test('static readers defer generated video sources but retain the playable link and regular media', () => {
  const html = renderMarkdown(
    '@[video](/files/video.webm "Sample")\n\n@[audio](/files/sound.wav)\n\n' +
      '<video controls src="/files/original.mp4"></video>',
  ).html;
  const result = staticReaderMarkdown(html);
  assert.match(result, /<video controls[^>]*><\/video><a href="\/files\/video\.webm"/);
  assert.doesNotMatch(result, /src="\/files\/video\.webm"/);
  assert.match(result, /<audio[^>]*src="\/files\/sound\.wav"/);
  assert.match(result, /<video[^>]*src="\/files\/original\.mp4"/);
  assert.match(staticMarkdown(html), /<video[^>]*src="\/files\/video\.webm"/);
});

test('imported articles keep legacy anchors, hidden content semantics and disabled task boxes', () => {
  const input =
    '<a name="旧章节"></a><a name="old" id="modern"></a><a href="#旧章节">跳转</a>' +
    '<p hidden><img src="/hidden.png"></p><span hidden="until-found">Text</span>' +
    '<input type="text"><input type="hidden">' +
    '<input type="CHECKBOX" checked onclick="invalid()">';
  for (const render of [staticMarkdown, staticReaderMarkdown]) {
    const html = render(input);
    assert.match(html, /<a id="旧章节"><\/a><a id="modern"><\/a><a href="#旧章节">/);
    assert.match(html, /<p hidden[^>]*><img src="\/hidden.png"/);
    assert.match(html, /<span hidden="until-found">Text<\/span>/);
    assert.equal((html.match(/<input\b/g) ?? []).length, 1);
    assert.match(html, /type="checkbox"[^>]*checked[^>]*disabled/);
    assert.doesNotMatch(html, /onclick|invalid/);
  }
});

test('network-path media and links use HTTPS while the existing URL restrictions still apply', () => {
  const input =
    '<a href="//cdn.example/file" rel="nofollow opener" target="_blank">external</a>' +
    '<a href="mailto:editor@example.org">mail</a><a href="tel:1234">call</a>' +
    '<picture><source srcset="//cdn.example/a.webp 1x,//cdn.example/b.webp 2x">' +
    '<img src="//cdn.example/cover.png"></picture>' +
    '<video controls poster="//cdn.example/p.png"><source src="//cdn.example/v.mp4">' +
    '<track kind="captions" src="//cdn.example/cc.vtt"></video>' +
    '<audio src="mailto:invalid"></audio><img src="//user:pass@invalid/p.png">' +
    '<img src="///invalid/a.png" srcset="javascript:invalid 1x, //invalid@host/test 2x">' +
    '<a href="javascript:invalid">bad</a><iframe src="//invalid/"></iframe>';
  for (const render of [staticMarkdown, staticReaderMarkdown]) {
    const html = render(input);
    assert.match(html, /href="https:\/\/cdn.example\/file" rel="nofollow noopener noreferrer"/);
    assert.match(html, /href="mailto:editor@example.org"/);
    assert.match(html, /href="tel:1234"/);
    assert.match(html, /srcset="https:\/\/cdn.example\/a.webp 1x, https:\/\/cdn.example\/b.webp 2x"/);
    for (const name of ['cover.png', 'p.png', 'v.mp4', 'cc.vtt']) {
      assert.ok(html.includes('="https://cdn.example/' + name + '"'), name);
    }
    assert.doesNotMatch(html, /invalid|javascript|<\/(?:source|track)>/);
  }
});
