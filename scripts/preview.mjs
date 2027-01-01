import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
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

const readerPages = /^\/(?:posts?|pages|tags|category|page|about|archives|friends|search|account)(?:\/|$)/;

export function preview({ root = resolve('out') } = {}) {
  return createServer(async (req, res) => {
    try {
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
      // A slug ending in .txt may also be a Next navigation payload.
      const payload = req.headers.rsc === '1' && name.endsWith('.txt');
      const files = readerPages.test(name) && !payload
        ? [name + '.html', name, name + '/index.html']
        : [name, name + '.html', name + '/index.html'];
      for (const file of files) if (await serve(file)) return;
      if (!await serve('/404.html', 404)) res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--target=cms')) throw new Error('请运行 npm run preview:cms 启动完整 CMS。');
  const port = Number(process.env.PORT || 9002);
  preview().listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + '/'));
}
