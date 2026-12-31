import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { needsReaderDocument, previewApiUrl, readReaderDocument, proxyReaderMedia, proxyMetrics } from '../../scripts/preview.mjs';

const dev = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(dev, '../..');
const host = '127.0.0.1';
const port = Number(process.env.QS_WEB_PORT || 9100);
const apiPort = Number(process.env.QS_API_PORT || 8787);
const web = 'http://' + host + ':' + port;
const api = 'http://' + host + ':' + apiPort;
const webOnly = process.argv.includes('--web');
const apiOnly = process.argv.includes('--api');
let server;
let watcher;
let stopping = false;

async function startWeb() {
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { default: tailwind } = await import('tailwindcss');
  const src = resolve(root, 'src');
  const cms = resolve(root, 'cms-web');
  const upstream = previewApiUrl(webOnly && process.env.CMS_API_URL || api);
  server = await createServer({
    root: dev,
    configFile: false,
    envFile: false,
    publicDir: false,
    resolve: { alias: { '@': src, '@cms': cms } },
    css: { postcss: { plugins: [tailwind(resolve(cms, 'tailwind.config.ts'))] } },
    server: {
      host, port, strictPort: true,
      fs: { allow: [dev, src, cms, resolve(root, 'node_modules')] },
    },
    plugins: [react(), {
      name: 'quillstack-development',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          const path = req.url.split('?')[0];
          if (path === '/api/metrics' && req.method === 'POST') return proxyMetrics(upstream,req,res);
          if (path === '/runtime-config.json') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ siteUrl: '/', apiBaseUrl: upstream }));
          } else if (path === '/favicon.ico') {
            try {
              const bytes = await readFile(resolve(src, 'app/site-icon.ico'));
              res.writeHead(200, { 'Content-Type': 'image/x-icon', 'Cache-Control': 'no-cache' });
              res.end(req.method === 'HEAD' ? undefined : bytes);
            } catch (err) {
              if (err.code !== 'ENOENT') return next(err);
              res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
            }
          } else {
            if (['GET', 'HEAD'].includes(req.method) && await proxyReaderMedia(upstream,new URL(req.url,web),req.method,res,req.headers)) return;
            if (['GET', 'HEAD'].includes(req.method) && req.headers.accept?.includes('text/html')
                && !path.startsWith('/@') && needsReaderDocument(path)) {
              try {
                const doc = await readReaderDocument(upstream, new URL(req.url, web), req.method);
                let body;
                if (req.method !== 'HEAD') {
                  body = await doc.text();
                  if (doc.headers.get('content-type')?.includes('text/html')) {
                    body = await vite.transformIndexHtml(path, body
                      .replace('<link rel="stylesheet" href="/assets/site.css">', '')
                      .replace('<link rel="stylesheet" href="/assets/reader.css">', '')
                      .replace('src="/assets/reader.js"', 'src="/main.js"')
                      .replace('</head>', '<meta name="robots" content="noindex,nofollow"></head>'));
                  }
                }
                res.writeHead(doc.status, {
                  'Content-Type': doc.headers.get('content-type') || 'text/plain; charset=utf-8',
                  'Cache-Control': 'no-store',
                }).end(body);
              } catch {
                res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('CMS API 暂不可用，请稍后刷新。');
              }
              return;
            }
            if (req.method === 'GET' && req.headers.accept?.includes('text/html')) req.url = '/index.html';
            next();
          }
        });
      },
    }],
  });
  await server.listen();
}

async function startApi() {
  const data = 'services/cms/data';
  await mkdir(resolve(root, data), { recursive: true });
  const tokenFile = resolve(root, data, 'dev-install-token.txt');
  try {
    await writeFile(tokenFile, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const token = (await readFile(tokenFile, 'utf8')).trim();
  if (!token) throw new Error(tokenFile + ' 为空，请填写本地安装令牌。');

  const manifest = 'services/cms/Cargo.toml';
  watcher = spawn('watchexec', [
    '--stdin-quit', '--restart', '--shell=none',
    '-w', 'services/cms/src', '-w', manifest, '-w', 'services/cms/Cargo.lock',
    '--', 'cargo', 'run', '--locked', '--manifest-path', manifest,
  ], {
    cwd: root, stdio: ['pipe', 'inherit', 'inherit'],
    env: {
      ...process.env,
      CMS_BIND: host + ':' + apiPort,
      CMS_SITE_URL: web, CMS_PUBLIC_API_URL: api,
      CMS_ALLOWED_ORIGINS: web + ',http://localhost:' + port,
      CMS_CONTENT_DIR: 'content',
      CMS_ADMIN_TOKEN: token,
      DATABASE_URL: 'sqlite://' + data + '/dev.db?mode=rwc',
      CMS_MEDIA_DIR: process.env.CMS_MEDIA_DIR || data + '/media',
      CMS_DEV_LEGACY_MEDIA: process.env.CMS_MEDIA_DIR ? '' : '1',
      CMS_TEMPLATE_FILE: '_qs/template.zip',
      REDIS_URL: '', CMS_CACHE_ENABLED: 'false',
    },
  });
  watcher.once('error', err => {
    console.error(err.code === 'ENOENT' ? '请安装 watchexec-cli 并将 watchexec 放入 PATH。' : err);
    void stop(1);
  });
  watcher.once('exit', code => { if (!stopping) void stop(code ?? 1); });
  console.log('Rust API  ' + api + '    首次安装令牌文件  ' + tokenFile);
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  watcher?.stdin.end();
  await server?.close();
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());

try {
  if (![port, apiPort].every(p => Number.isInteger(p) && p > 0 && p < 65536) || port === apiPort) {
    throw new Error('QS_WEB_PORT 和 QS_API_PORT 必须是不同的有效端口。');
  }
  if (!apiOnly) await startWeb();
  if (!webOnly && !stopping) await startApi();
  if (server && !stopping) console.log('读者前台  ' + web + '/    站主后台  ' + web + '/admin/');
} catch (error) {
  console.error(error.code === 'ERR_MODULE_NOT_FOUND' ? '请先运行 npm ci 和 npm ci --prefix tools/cms-dev。' : error);
  await stop(1);
}
