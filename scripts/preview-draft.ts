import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadSiteDocument } from '../src/lib/content-config';
import { readArticleBody } from '../src/lib/data';
import { escapeXml } from '../src/lib/discovery';
import { renderMarkdown } from '../src/lib/render-markdown';

import { servePlayback } from './playback.mjs';
import { staticMarkdown } from '../src/lib/static-markdown';
import { draftAsset } from '../src/lib/draft-asset';

async function renderPreview(key: string, page: boolean) {
  const { articles, pages } = await loadSiteDocument();
  const items = page ? pages ?? [] : articles;
  const matches = items.filter((item) => item.id === key || item.slug === key);
  if (!matches.length) throw new Error((page ? '找不到独立页面 ' : '找不到文章 ') + key);
  if (matches.length > 1) throw new Error('有多个匹配项，请使用唯一的 ID 或 slug。');
  const article = matches[0];
  const title = escapeXml(article.title);
  let html = staticMarkdown(renderMarkdown(await readArticleBody(article)).html);
  if (html.includes('class="qs-math"')) {
    const { default: katex } = await import('katex');
    html = html.replace(/<(span|div) class="qs-math" data-tex="(inline|display)">([^<]*)<\/\1>/g,
      (fallback, _tag, mode, value) => {
        if (value.length > 40960) return fallback;
        const tex = value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
        try {
          return katex.renderToString(tex, {displayMode:mode === 'display', trust:false, maxSize:20,
            maxExpand:500, output:'mathml', throwOnError:true, strict:'ignore'});
        } catch { return fallback; }
      });
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>本地预览 · ${title}</title><style>
:root{color-scheme:light dark}body{max-width:48rem;margin:2rem auto;padding:0 1rem;font:17px/1.8 system-ui;overflow-wrap:anywhere}
img,iframe,audio,video,math{max-width:100%;height:auto}pre{overflow:auto;padding:1rem;background:#8882}
header{border-bottom:2px solid #efa943;padding:.5rem 0}blockquote{margin:1rem 0;padding-left:1rem;border-left:3px solid #efa943}
</style></head><body><header>仅本机预览 · 保存后刷新可查看修改</header>
<main><h1>${title}</h1><article>${html}</article></main></body></html>`;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string' }, stdout: { type: 'boolean' }, page: { type: 'boolean' } },
  });
  const port = Number(values.port ?? 9010);
  if (positionals.length !== 1 || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('用法 npm run preview:draft -- <ID 或 slug> [--page] [--port 9010] [--stdout]');
  }
  const key = positionals[0];
  const page = !!values.page;
  const html = await renderPreview(key, page);
  if (values.stdout) {
    process.stdout.write(html);
    return;
  }
  const server = createServer(async (req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    try {
      const name = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (name === '/') {
        const html = await renderPreview(key, page);
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      }
      const asset = draftAsset(name);
      if (!asset) {
        return res.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('预览只支持 public 内的图片和 uploads、files 目录下的安全附件。');
      }
      const root = await realpath('public');
      const file = await realpath(path.resolve(root, '.' + name));
      const info = await stat(file);
      if (!file.startsWith(root + path.sep) || !info.isFile()) return res.writeHead(404).end();
      if (asset.download) res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
      if (/^(audio|video)\//.test(asset.type)) return await servePlayback(req, res, file, asset.type, info.size);
      res.writeHead(200, { 'Content-Type': asset.type });
      if (req.method === 'HEAD') return res.end();
      await pipeline(createReadStream(file), res);
    } catch {
      if (res.headersSent) return res.destroy();
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('文件不存在或无法预览，请检查文章配置。');
    }
  });
  server.on('error', (error) => { console.error('无法启动预览', error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') console.log('http://127.0.0.1:' + address.port + '/');
  });
}

main().catch((error) => {
  console.error('预览失败', error.message);
  process.exitCode = 1;
});
