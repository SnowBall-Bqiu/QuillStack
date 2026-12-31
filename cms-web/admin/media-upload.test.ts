import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { renderMarkdown } from '@/lib/render-markdown';
import { Client } from '../api';
import {
  isCustomExtension, unsupportedMediaPath, mediaCopyBase, mediaCopyText, editorMediaMarkdown, mediaMarkdown, normalizeExtension, uploadOptions, uploadFiles, uploadSize,
  mediaPath, privatePreviewRequest,
  type MediaRules, type UploadProgress,
} from './media-upload';

const rules: MediaRules = {
  revision: '1', formats: ['png', 'jpeg', 'webp', 'avif'], maxBytes: 12_000_000, limitBytes: 64_000_000,
  blockedExtensions: ['html', 'js', 'exe'],
  availableFormats: [
    { id: 'png', label: 'PNG', mime: 'image/png', extensions: ['png'] },
    { id: 'jpeg', label: 'JPEG', mime: 'image/jpeg', extensions: ['jpg', 'jpeg'] },
    { id: 'webp', label: 'WebP', mime: 'image/webp', extensions: ['webp'] },
    { id: 'avif', label: 'AVIF', mime: 'image/avif', extensions: ['avif'] },
    { id: 'pdf', label: 'PDF', mime: 'application/pdf', extensions: ['pdf'] },
  ],
};

test('上传提示、文件选择与校验使用同一份媒体首选项', () => {
  const options = uploadOptions({ ...rules, formats: ['jpeg'], maxBytes: 512_000 });
  assert.equal(options.accept, 'image/jpeg,.jpg,.jpeg');
  assert.equal(options.hint, 'JPEG · 单个文件最大 512 KB');
  assert.equal(uploadSize(12_000_000), '12 MB');
  assert.equal(uploadSize(12 * 1024 * 1024), '12.582912 MB');
  for (const name of ['abc.jpeg', '中文.JPG']) {
    options.validate({ name, size: 512_000 } as File);
    assert.throws(() => options.validate({ name, size: 512_001 } as File), /512 KB/);
  }
  assert.throws(() => options.validate(new File(['image'], 'photo.png')), /仅允许上传 JPEG/);
});

test('自定义后缀支持点号和大小写，拒绝路径、脚本与超长后缀', () => {
  for (const raw of [' .PSD ', '*.psd', 'psd']) assert.equal(normalizeExtension(raw), 'psd');
  for (const raw of ['.JS', 'a/b', 'x.exe', 'html', '.', '..png', 'a'.repeat(17)]) {
    assert.ok(!isCustomExtension(normalizeExtension(raw), rules.blockedExtensions));
  }
  const mixed = { ...rules, formats: ['png', 'pdf', 'psd'] };
  const options = uploadOptions(mixed);
  assert.equal(options.accept, 'image/png,.png,.pdf,.psd');
  assert.equal(options.isImage('/uploads/a.jpg'), true);
  assert.equal(options.isImage('/uploads/a.PDF'), false);
  assert.equal(options.imagesOnly, false);
  options.validate(new File(['abc'], 'demo.PSD'));
  const picker = uploadOptions(mixed, true);
  assert.equal(picker.accept, 'image/png,.png');
  assert.throws(() => picker.validate(new File(['abc'], 'demo.pdf')));
  assert.equal(uploadOptions({ ...rules, formats: ['pdf'] }, true).accept, '');
});

test('正文插入图片或附件时选择正确的 Markdown 语法并转义文件名', () => {
  assert.equal(mediaMarkdown('/uploads/a.png', true), '![](/uploads/a.png)');
  assert.equal(mediaMarkdown('/uploads/a.pdf', false), '[下载 PDF 文件](/uploads/a.pdf)');
  assert.equal(mediaMarkdown('/uploads/a (1).pdf', false, '文档[1].pdf'), '[文档\\[1\\].pdf](/uploads/a%20%281%29.pdf)');
  assert.equal(mediaMarkdown('/files/2026/热度　#1%.pdf', false),
    '[下载 PDF 文件](/files/2026/%E7%83%AD%E5%BA%A6%E3%80%80%231%25.pdf)');
});

test('复制图片的三种格式仅编码一次，不将上传原名写进图片描述', () => {
  const raw = '/uploads/图 #%23(1).png';
  const path = '/uploads/%E5%9B%BE%20%23%2523%281%29.png';
  const name = '私人照片.png';
  assert.equal(mediaCopyText('path', raw, true, name), path);
  assert.equal(mediaCopyText('md', raw, true, name), `![](${path})`);
  assert.equal(mediaCopyText('html', raw, true, name), `<img src="${path}" alt="">`);
});

test('复制附件生成单行链接，对文件名中的 HTML 和 Markdown 标记分别转义', () => {
  const raw = '/files/2026/a & b.pdf';
  const path = '/files/2026/a%20%26%20b.pdf';
  assert.equal(mediaCopyText('path', raw, false, '报告.pdf'), path);
  assert.equal(mediaCopyText('md', raw, false, '[附件]\r\n*1*.pdf'), `[\\[附件\\] \\*1\\*.pdf](${path})`);
  assert.equal(mediaCopyText('html', raw, false, '例子 &\n<b>.pdf'), `<a href="${path}">例子 &amp; &lt;b&gt;.pdf</a>`);
  assert.equal(mediaCopyText('html', raw, false, ''), `<a href="${path}">下载 PDF 文件</a>`);
});

test('复制地址只取有效的公开站点地址，保留端口和部署目录', () => {
  assert.equal(mediaCopyBase('https://blog.example///'), 'https://blog.example');
  assert.equal(mediaCopyBase(' http://localhost:9100/site-1/blog/ '), 'http://localhost:9100/site-1/blog');
  for (const invalid of [undefined, '', '/', '//blog.example', 'https:///missing', 'ftp://example.org',
    'javascript:alert(1)', 'https://user:secret@example.org', 'https://example.org?token=x',
    'https://example.org/#section', 'https://example.org/path?', 'http://ex\nample.org']) {
    assert.equal(mediaCopyBase(invalid), undefined);
  }
});

test('路径、Markdown 和 HTML 支持完整图片和附件网址，部署目录与文件名仅编码一次', () => {
  const base = mediaCopyBase('https://blog.example:8443/专栏%20(1)&2/');
  const root = 'https://blog.example:8443/%E4%B8%93%E6%A0%8F%20%281%29%262';
  assert.equal(base, root);
  const image = '/uploads/图 #1%.png';
  const file = '/files/a (2).pdf';
  const imageUrl = root + '/uploads/%E5%9B%BE%20%231%25.png';
  const fileUrl = root + '/files/a%20%282%29.pdf';
  assert.equal(mediaCopyText('path', image, true, '', base), imageUrl);
  assert.equal(mediaCopyText('md', image, true, '', base), '![](' + imageUrl + ')');
  assert.equal(mediaCopyText('html', image, true, '', base), '<img src="' + imageUrl + '" alt="">');
  assert.equal(mediaCopyText('path', file, false, '', base), fileUrl);
  assert.equal(mediaCopyText('md', file, false, '附件[2]', base), '[附件\\[2\\]](' + fileUrl + ')');
  assert.equal(mediaCopyText('html', file, false, 'A & B', base), '<a href="' + fileUrl + '">A &amp; B</a>');
});

test('多图上传按文件顺序发送原件，编码文件名，失败后继续上传', async () => {
  const files = ['封面 & 1.JPG', 'bad.webp', 'last.avif'].map(name => new File(['image'], name));
  const progress: UploadProgress[] = [];
  const requests: string[] = [];
  const result = await uploadFiles({
    async send(path, init) {
      assert.equal(init?.method, 'POST');
      assert.equal(init.body, files[requests.length]);
      requests.push(path);
      if (requests.length === 2) throw new Error('存储写入失败');
      return Response.json({ url: '/uploads/' + requests.length + '.jpg' });
    },
  }, files, uploadOptions(rules), state => progress.push(state));
  assert.deepEqual(requests, files.map(file => '/api/admin/uploads?name=' + encodeURIComponent(file.name)));
  assert.deepEqual(progress, files.map(({ name }, i) => ({ name, current: i + 1, total: files.length })));
  assert.deepEqual([...result.uploaded], ['/uploads/1.jpg', '/uploads/3.jpg']);
  assert.deepEqual(result.errors, ['bad.webp（存储写入失败）']);
});

test('拖放和文件选择共用大小、扩展名校验，跳过无效文件', async () => {
  const files = [
    new File(['hello'], 'notes.txt'), new File([], 'empty.png'),
    { name: 'huge.png', size: 12_000_001 } as File,
    { name: 'ok.jpeg', size: 12_000_000 } as File,
  ];
  const names: string[] = [];
  const result = await uploadFiles({
    async send(path) { names.push(path); return Response.json({ url: '/uploads/ok.jpg' }); },
  }, files, uploadOptions(rules), () => {});
  assert.deepEqual(names, ['/api/admin/uploads?name=ok.jpeg']);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /notes.txt/);
  assert.match(result.errors[1], /文件为空/);
  assert.match(result.errors[2], /12 MB/);
});

test('编辑提示定位相对路径和路由冲突，忽略外链、查询参数及支持的媒体', () => {
  const check = (path: string) => unsupportedMediaPath(path, ['https://cms.example']);
  for (const path of ['/images/a.png', '../uploads/a.pdf', 'https://cms.example/files/中文.pdf', '/assets/p.png',
    'https://elsewhere.example/posts/cover.png', '//elsewhere.example/a.jpg', '/posts/a', '#title', 'data:image/png;base64,xyz']) {
    assert.equal(check(path), undefined, path);
  }
  assert.equal(check('./uploads/a.png?key=abc'), './uploads/a.png');
  assert.equal(check('https://cms.example/posts/hello.png'), '/posts/hello.png');
  assert.equal(check('../../bad.png'), '../../bad.png');
  assert.equal(check('photos/a.png'), 'photos/a.png');
  assert.equal(check('/downloads/report.pdf'), '/downloads/report.pdf');
});

test('editor embeds playable uploads while library copy retains an attachment link', () => {
  assert.match(editorMediaMarkdown('/uploads/录音 (1).mp3',false), /@\[audio\]\(\/uploads\//);
  assert.match(editorMediaMarkdown('/files/a.mp4',false), /@\[video\]/);
  assert.equal(editorMediaMarkdown('/files/a.pdf',false), mediaMarkdown('/files/a.pdf',false));
  assert.equal(mediaCopyText('md','/files/a.mp4',false,'a'),'[a](/files/a.mp4)');
});

test('媒体库与直接上传的音视频经预览渲染后，私有请求仍指向原文件，保留文件名中的特殊字符', () => {
  const api = new Client({ apiBaseUrl: 'https://cms.example/api-root', siteUrl: 'https://blog.example/site' });
  const bases = [api.config.apiBaseUrl, api.config.siteUrl];
  for (const [path, kind] of [['/files/录音 #1%.mp3', 'audio'], ['/uploads/课?程%23(2).mp4', 'video']]) {
    for (const name of [undefined, '原名']) {
      const markdown = editorMediaMarkdown(path, false, name);
      const { html } = renderMarkdown(markdown, undefined, true);
      assert.ok(html.includes('<' + kind + ' '));
      const src = html.match(/ src="([^"]+)"/)?.[1];
      assert.equal(src, mediaPath(path));
      const absolute = api.media(src);
      assert.ok(absolute);
      for (const root of [absolute, api.config.siteUrl + src]) {
        const request = privatePreviewRequest(api, root + '?expires=123#player', bases);
        assert.ok(request);
        const url = new URL(api.url(request));
        assert.equal(url.pathname, '/api-root/api/admin/media');
        assert.deepEqual([...url.searchParams], [['path', path]]);
        assert.equal(unsupportedMediaPath(root, bases), undefined);
      }
    }
    const misplaced = path.replace(/^\/[^/]+/, '/posts');
    assert.equal(unsupportedMediaPath(mediaPath(misplaced), bases), misplaced);
  }
  for (const src of ['https://other.example/uploads/a.mp3', 'https://cms.example/api-root-other/files/a.mp4',
    api.url('/posts/article'), api.url('/uploads/bad%zz.mp3')]) {
    assert.equal(privatePreviewRequest(api, src, bases), undefined);
  }
});
