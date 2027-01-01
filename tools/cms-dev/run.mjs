import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { backendReady } from './backend.mjs';

const dev = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(dev, '../..');
const host = '127.0.0.1';
const preview = process.argv.includes('--preview');
if (process.argv.slice(2).some(arg => arg !== '--preview')) throw new Error('仅支持整套 CMS 开发或预览。');
const port = Number(process.env.QS_WEB_PORT || (preview && process.env.PORT) || 9100);
const apiPort = Number(process.env.QS_API_PORT || 8787);
const web = 'http://' + host + ':' + port;
const api = 'http://' + host + ':' + apiPort;
const shutdown = new AbortController();
let server;
let watcher;
let stopping = false;

async function startWeb() {
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { default: tailwind } = await import('tailwindcss');
  const src = resolve(root, 'src');
  const cms = resolve(root, 'cms-web');
  const backend = '^/(?:api|share|files|uploads|images|healthz|rss\\.xml|sitemap\\.xml)(?:/|\\?|$)';
  const media = '^/(?!posts?/|pages/|category/|tags/|admin/|@).*\\.(?:png|svg|jpe?g|gif|avif|webp|ico|bmp|tiff?|heic|heif|jxl)(?:\\?|$)';
  const proxied = new RegExp(backend + '|' + media, 'i');
  const ready = backendReady(host, apiPort, shutdown.signal);
  server = await createServer({
    root: dev,
    configFile: false,
    envFile: false,
    publicDir: false,
    resolve: { alias: { '@': src, '@cms': cms } },
    css: { postcss: { plugins: [tailwind(resolve(cms, 'tailwind.config.ts'))] } },
    server: {
      host, port, strictPort: true,
      proxy: { [backend]: api, [media]: api },
      fs: { allow: [dev, src, cms, resolve(root, 'node_modules')] },
    },
    plugins: [react(), {
      name: 'quillstack-development',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          const path = req.url.split('?')[0];
          if (path === '/favicon.ico') {
            try {
              const bytes = await readFile(resolve(src, 'app/site-icon.ico'));
              res.writeHead(200, { 'Content-Type': 'image/x-icon', 'Cache-Control': 'no-cache' });
              res.end(req.method === 'HEAD' ? undefined : bytes);
            } catch (err) {
              if (err.code !== 'ENOENT') return next(err);
              res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
            }
          } else {
            // Browsers request text/html. Preview crawlers often send */*.
            // Leave Vite's module, stylesheet and HMR requests untouched.
            const reader = /^\/(?:$|(?:posts?|pages|page|category|tags|archives|about|friends|search|account|plugins)(?:\/|$))/.test(path);
            const documentRequest = ['GET', 'HEAD'].includes(req.method) && (reader || req.headers.accept?.includes('text/html'))
              && !/^\/(?:@|admin(?:\/|$)|assets\/|index\.html$)/.test(path);
            const proxyRequest = proxied.test(req.url);
            if (proxyRequest || documentRequest) {
              const online = await ready();
              if (res.destroyed) return;
              if (!online) {
                res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '2' })
                  .end('本地 CMS 尚未就绪，请检查 Rust 编译日志后刷新。');
                return;
              }
            }
            if (proxyRequest) return next();
            if (documentRequest) {
              try {
                const doc = await fetch(api + req.url, { method: req.method, redirect: 'manual', signal: AbortSignal.timeout(10000) });
                if (doc.status === 308) {
                  res.writeHead(308, { Location: doc.headers.get('location') }).end();
                  return;
                }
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
  const run = ['run', '--locked', '--manifest-path', manifest];
  watcher = spawn(preview ? 'cargo' : 'watchexec', preview ? run : [
    '--stdin-quit', '--restart', '--shell=none',
    '-w', 'services/cms/src', '-w', manifest, '-w', 'services/cms/Cargo.lock',
    '--', 'cargo', ...run,
  ], {
    cwd: root, stdio: ['pipe', 'inherit', 'inherit'],
    env: {
      ...process.env,
      CMS_BIND: host + ':' + (preview ? port : apiPort),
      CMS_DEV_VITE: preview ? '' : '1',
      CMS_WEB_DIR: preview ? resolve(root, 'dist/cms') : '',
      CMS_SITE_URL: web,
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
    console.error(!preview && err.code === 'ENOENT' ? '请安装 watchexec-cli 并将 watchexec 放入 PATH。' : err);
    void stop(1);
  });
  watcher.once('exit', code => { if (!stopping) void stop(code ?? 1); });
  console.log('首次安装令牌文件  ' + tokenFile);
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  shutdown.abort();
  process.exitCode = code;
  if (preview) watcher?.kill('SIGINT');
  else watcher?.stdin.end();
  await server?.close();
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());

try {
  if (!(preview ? [port] : [port, apiPort]).every(p => Number.isInteger(p) && p > 0 && p < 65536) || (!preview && port === apiPort)) {
    throw new Error('QS_WEB_PORT 和 QS_API_PORT 必须是不同的有效端口。');
  }
  if (!preview) await startWeb();
  if (!stopping) await startApi();
  if (!stopping) console.log('读者前台  ' + web + '/    站主后台  ' + web + '/admin/');
} catch (error) {
  console.error(error.code === 'ERR_MODULE_NOT_FOUND' ? '请先运行 npm ci 和 npm ci --prefix tools/cms-dev。' : error);
  await stop(1);
}
