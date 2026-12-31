import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { realpath, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { playerTypes, servePlayback } from './playback.mjs';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', xml: 'application/xml',
  json: 'application/json', txt: 'text/plain', svg: 'image/svg+xml', ico: 'image/x-icon',
  png: 'image/png', webp: 'image/webp', avif: 'image/avif', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic',
  heif: 'image/heif', jxl: 'image/jxl', woff: 'font/woff', woff2: 'font/woff2', wasm: 'application/wasm' };

const reservedPaths = /^\/(?:api|assets|images|uploads|files|share|healthz|admin)(?:\/|$)/;
const readerPages = /^\/(?:posts?|pages|tags|category|page|about|archives|friends|search|account)(?:\/|$)/;
const assetExtensions = /\.(?:m?js|css|xml|png|svg|jpe?g|gif|avif|webp|ico|json|woff2?|bmp|tiff?|heic|heif|jxl)$/i;

// Shared by the development server and the built CMS preview. The resolved
// value is sent to browsers, so never include credentials or echo bad input.
export function previewApiUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const invalid = new Error('请将 CMS_API_URL 设为不含账号、密码、查询或片段的 HTTP(S) 地址。');
  if (!/^https?:\/\/[^/]/i.test(raw) || /[?#\\\s\x00-\x1f\x7f]/.test(raw)) throw invalid;
  let url;
  try { url = new URL(raw); } catch { throw invalid; }
  if (url.username || url.password) throw invalid;
  return url.href.replace(/\/+$/, '');
}

export function needsReaderDocument(path) {
  return readerPages.test(path) || (path !== '/index.html' && !reservedPaths.test(path) && !assetExtensions.test(path));
}

export function readReaderDocument(api, url, method) {
  const path = url.pathname === '/' ? '' : url.pathname;
  return fetch(api.replace(/\/$/, '') + '/api/public/document' + path + url.search, {
    method, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
}

// Serve local attachment links on the reader origin too, preserving private
// file 404s, CDN redirects, download disposition and byte streaming.
export async function proxyReaderMedia(api, url, method, res, incoming = {}) {
  const path = url.pathname;
  if (readerPages.test(path) || path === '/favicon.ico' || /^\/(?:api|admin|@)/.test(path)) return false;
  if (!/^\/(?:uploads|files|images)\//.test(path) && !/\.(?:png|svg|jpe?g|gif|avif|webp|ico|bmp|tiff?|heic|heif|jxl)$/i.test(path)) return false;
  try {
    const headersIn = {};
    if (incoming.range) headersIn.range = incoming.range;
    if (['audio','video'].includes(incoming['sec-fetch-dest'])) headersIn['sec-fetch-dest'] = incoming['sec-fetch-dest'];
    const upstream = await fetch(api.replace(/\/$/, '') + path + url.search, {
      method, headers: headersIn, redirect: 'manual', signal: AbortSignal.timeout(60_000),
    });
    const headers = { 'X-Content-Type-Options': 'nosniff' };
    for (const key of ['content-type','content-disposition','content-security-policy','cache-control','location','referrer-policy','accept-ranges','content-range']) {
      if (upstream.headers.has(key)) headers[key] = upstream.headers.get(key);
    }
    if (upstream.headers.has('content-length') && !upstream.headers.has('content-encoding')) {
      headers['content-length'] = upstream.headers.get('content-length');
    }
    res.writeHead(upstream.status, headers);
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
    else res.end();
  } catch {
    if (!res.headersSent) res.writeHead(502).end();
    else res.destroy();
  }
  return true;
}

// The monitoring endpoint is the only same-origin POST accepted by the
// reader preview. Never forward cookies, tokens or arbitrary API paths.
export async function proxyMetrics(api, req, res) {
  if ((req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
    req.headers['content-type']?.split(';')[0] !== 'application/json') return res.writeHead(400).end();
  const chunks=[];
  let size=0;
  try {
    for await (const chunk of req) {
      size+=chunk.length;
      if (size > 2048) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const reply=await fetch(api.replace(/\/$/,'')+'/api/metrics',{
      method:'POST',body:Buffer.concat(chunks),headers:{'content-type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(5000),
    });
    await reply.body?.cancel();
    res.writeHead(reply.status,{'Cache-Control':'no-store'}).end();
  } catch { if (!res.headersSent) res.writeHead(502).end(); }
}

export function preview({ cms = false, root = resolve(cms ? 'dist/cms' : 'out'), api } = {}) {
  if (cms && api) api = previewApiUrl(api);
  return createServer(async (req, res) => {
    try {
      if (cms && api && req.url==='/api/metrics' && req.method==='POST') return await proxyMetrics(api,req,res);
      if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/index.html') return res.writeHead(308, {Location:'/' + url.search}).end();
      if (readerPages.test(url.pathname) && url.pathname.endsWith('/')) {
        return res.writeHead(308, {Location:url.pathname.replace(/\/+$/, '') + url.search}).end();
      }
      const legacySearch = url.pathname.match(/^\/search\/page\/(\d+)$/);
      if (legacySearch) {
        url.searchParams.set('page',legacySearch[1]);
        return res.writeHead(308,{Location:'/search' + url.search}).end();
      }
      const name = decodeURIComponent(url.pathname).replace(/\/$/, '') || '/index';
      if (/[\\\0:]/.test(name) || name.split('/').includes('..')) return res.writeHead(400).end();
      if (cms && name === '/runtime-config.json' && api) {
        return res.writeHead(200, { 'Content-Type':'application/json', 'Cache-Control':'no-store' })
          .end(JSON.stringify({ apiBaseUrl: api, siteUrl: '/' }));
      }
      // A copied public directory can contain links. Keep both the requested
      // path and the resolved file inside the preview's own output directory.
      const directory = await realpath(root).catch(() => null);
      const serve = async (file, status = 200) => {
        if (!directory) return false;
        const requested = resolve(directory, '.' + file);
        if (!requested.startsWith(directory + sep)) return false;
        const path = await realpath(requested).catch(() => null);
        if (!path?.startsWith(directory + sep)) return false;
        const info = await stat(path).catch(() => null);
        if (!info?.isFile()) return false;
        const extension = extname(path).slice(1).toLowerCase();
        if (Object.hasOwn(playerTypes, extension)) {
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          await servePlayback(req, res, path, playerTypes[extension], info.size);
          return true;
        }
        res.writeHead(status, { 'Content-Type': Object.hasOwn(types,extension) ? types[extension] : 'application/octet-stream',
          'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' });
        if (req.method === 'HEAD') res.end();
        // A cancelled prefetch must release the file before a new build can
        // rotate this directory on Windows.
        else await pipeline(createReadStream(path), res);
        return true;
      };
      if (!(cms && api && url.pathname === '/')) {
        // A slug may end in .html or .txt and shadow the files exported for
        // another slug. Next requests the latter as a navigation payload.
        const payload = req.headers.rsc === '1' && name.endsWith('.txt');
        const files = !cms && readerPages.test(name) && !payload
          ? [name + '.html', name, name + '/index.html']
          : [name, name + '.html', name + '/index.html'];
        for (const file of files) if (await serve(file)) return;
      }
      if (cms && /^\/admin(?:\/|$)/.test(name) && !assetExtensions.test(name) && await serve('/admin/index.html')) return;
      if (cms && !api && readerPages.test(name) && await serve('/index.html')) return;
      if (cms && api && await proxyReaderMedia(api,url,req.method,res,req.headers)) return;
      if (cms && needsReaderDocument(url.pathname) && api) {
        try {
          const document = await readReaderDocument(api, url, req.method);
          const body = req.method === 'HEAD' ? undefined : await document.text();
          res.writeHead(document.status, {
            'Content-Type': document.headers.get('content-type') || 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          }).end(body);
        } catch {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('暂时无法读取 CMS，请稍后重试。');
        }
        return;
      }
      if (!await serve('/404.html', 404)) res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cms = process.argv.includes('--target=cms');
  const port = Number(process.env.PORT || (cms ? 9100 : 9002));
  preview({ cms, api: process.env.CMS_API_URL || 'http://127.0.0.1:8787' })
    .listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + (cms ? '/admin/' : '/')));
}
