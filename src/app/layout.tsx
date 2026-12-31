import { defaultLocale } from '@/lib/reader-locale';
import type { Metadata, Viewport } from 'next';
import { Toaster } from '@/components/ui/toaster';
import './globals.css';
import { ThemeProvider } from '@/components/ThemeProvider';
import { readerFontUrls } from '@/lib/reader';
import { readerBranding, readerStyles, seasonScript } from '@/lib/reader-appearance';
import { readingLayoutScript } from '@/lib/reading-preferences';
import { getSettingsSync, getSiteMetadata } from '@/lib/config';

export function generateMetadata(): Metadata {
  const siteMetadata = getSiteMetadata();
  const settings = getSettingsSync();
  const { faviconUrl } = readerBranding(settings.branding);
  return {
    title: {
      default: siteMetadata.title,
      template: '%s | ' + siteMetadata.title,
    },
    description: siteMetadata.description,
    keywords: siteMetadata.keywords,
    authors: [{ name: siteMetadata.author }],
    creator: siteMetadata.author,
    publisher: siteMetadata.author,
    metadataBase: new URL(siteMetadata.siteUrl),
    openGraph: {
      type: 'website',
      locale: defaultLocale(settings.i18n) === 'en' ? 'en_US' : 'zh_CN',
      siteName: siteMetadata.title,
      images: [
        {
          url: '/og/home.jpg',
          width: 1200,
          height: 630,
          alt: siteMetadata.title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      creator: siteMetadata.twitterHandle,
      images: ['/og/home.jpg'],
    },
    icons: {
      icon: { url: faviconUrl, sizes: 'any' },
      shortcut: faviconUrl,
      apple: faviconUrl,
    },
    verification: {
      // 可以在这里添加搜索引擎验证代码
      // google: 'your-google-verification-code',
    },
  };
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: 'white' },
    { media: '(prefers-color-scheme: dark)', color: '#0f172a' },
  ],
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const settings = getSettingsSync();
  const fontUrls = readerFontUrls(settings.theme);
  const styles = readerStyles(settings.theme);
  return (
    <html lang={defaultLocale(settings.i18n)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: readingLayoutScript }} />
        {settings.theme.season === 'auto' && <script dangerouslySetInnerHTML={{ __html: seasonScript }} />}
        {styles && <style dangerouslySetInnerHTML={{ __html: styles }} />}
        {fontUrls.length > 0 && <>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        </>}
        {fontUrls.map(href => <link key={href} href={href} rel="stylesheet" />)}
      </head>
      <body className="font-body antialiased min-h-screen bg-background">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          {children}
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
