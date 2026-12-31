import type { NextConfig } from 'next';

export default function createNextConfig(): NextConfig {
  const server = process.env.QS_NEXT_MODE === 'isr';
  // Next removes the export destination first. Only accept the driver's
  // temporary directory name. Keep this config self-contained for next start.
  const stage = !server && process.env.QS_EXPORT_STAGE;
  if (stage && !/^export-[A-Za-z0-9]{6}$/.test(stage)) throw new Error('静态构建临时目录无效');
  return {
    // The server-only route.js entry is intentionally absent from file exports.
    outputFileTracingRoot: process.cwd(),
    pageExtensions: server ? ['tsx', 'ts', 'js'] : ['tsx', 'ts'],
    ...(server ? {
      distDir: '.next-isr',
      // Keep same-origin rewrites local when Next is bound to a loopback IP.
      skipMiddlewareUrlNormalize: true,
      async redirects() {
        // Match the file preview and Nginx for bookmarks from older readers.
        return [
          { source: '/index.html', destination: '/', permanent: true },
          { source: '/search/page/:page([0-9]+)', destination: '/search?page=:page', permanent: true },
        ];
      },
      async rewrites() {
        return {
          beforeFiles: [
            ...['search-index.json', 'rss.xml', 'sitemap.xml', 'favicon.ico'].map(name => ({
              source: '/' + name, destination: '/reader-assets/' + name,
            })),
            // Custom files in public/og still belong to the site owner.
            {
              source: '/og/:asset((?:home|default|(?:article|category)-[^/]+)\\.jpg)',
              destination: '/reader-assets/:asset',
            },
          ],
          afterFiles: [], fallback: [],
        };
      },
    } : {
      output: 'export' as const,
      ...(stage ? { distDir: '_qs/' + stage + '/out' } : {}),
    }),
    images: {
      unoptimized: !server,
      remotePatterns: [
        {
          protocol: 'https',
          hostname: 'placehold.co',
          port: '',
          pathname: '/**',
        },
        {
          protocol: 'https',
          hostname: 'images.unsplash.com',
          port: '',
          pathname: '/**',
        },
        {
          protocol: 'https',
          hostname: 'picsum.photos',
          port: '',
          pathname: '/**',
        },
      ],
    },
  };
}
