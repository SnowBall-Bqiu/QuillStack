import { NextResponse } from 'next/server';
import { routeOwner } from './lib/server-visibility';

export const config = {
  runtime: 'nodejs',
  matcher: [
    '/posts/:path*',
    '/post/:path*',
    '/pages/:path*',
    '/og/:path*',
    '/reader-assets/:path*',
    '/_next/image',
  ],
};

export async function middleware(request) {
  if (process.env.QS_NEXT_MODE !== 'isr') return;
  const headers = {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'Content-Type': 'text/html; charset=utf-8',
  };
  try {
    const { pathname, searchParams } = request.nextUrl;
    const optimized = pathname === '/_next/image';
    let path = pathname;
    if (optimized) {
      // Image optimization has a separate cache, ahead of the source request.
      const src = searchParams.get('url');
      if (!src?.startsWith('/') || src.startsWith('//')) return;
      path = new URL(src, request.nextUrl.origin).pathname;
      if (!/^\/(?:og|reader-assets)\//.test(path)) return;
    }
    const owner = await routeOwner(path);
    if (owner === undefined) return;
    if (owner) {
      const target = new URL(request.url);
      if (optimized) {
        const versioned = path + '?v=' + owner;
        if (searchParams.get('url') === versioned) return;
        target.searchParams.set('url', versioned);
      } else if (/^\/(?:posts?|pages)\//.test(path)) {
        const split = path.lastIndexOf('/') + 1;
        target.pathname = path.slice(0, split) + '~' + owner + '~' + path.slice(split);
      } else return;
      return NextResponse.rewrite(target);
    }
    return new Response(
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>404</title><main><h1>404</h1><p>文章未公开或已经移走。</p><p lang="en">Page not found.</p><a href="/">返回首页 · Home</a></main></html>',
      { status: 404, headers },
    );
  } catch {
    return new Response('站点内容暂时不可用。Content temporarily unavailable.', {
      status: 503,
      headers,
    });
  }
}
