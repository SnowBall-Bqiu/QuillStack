import NextPictures from '@/components/site/NextPictures';
import { Fragment, type ReactNode } from 'react';
import { getSiteSettings } from '@/lib/data';
import BackToTopButton from '@/components/site/BackToTopButton';
import SiteFooter from '@/components/site/StaticSiteFooter';
import SiteHeader from '@/components/site/StaticSiteHeader';
import { readerLayout } from '@/lib/theme-pack';
import { readerFonts } from '@/lib/reader';
import type { Metadata } from 'next';
import ReadingProvider from '@/components/site/ReadingPreferences';
import { ReaderLanguage } from '@/components/site/ReaderLanguage';

// File exports are still rebuilt on demand. Next server deployments revalidate
// the page cache and can generate previously unseen public paths.
export const revalidate = 60;

export const metadata: Metadata = {
  robots: {
    index: true, follow: true,
    googleBot: { index: true, follow: true, 'max-video-preview': -1, 'max-image-preview': 'large', 'max-snippet': -1 },
  },
};

export default async function SiteLayout({ children }: { children: ReactNode }) {
  const settings = await getSiteSettings();
  const Pictures = process.env.QS_NEXT_MODE === 'isr' ? NextPictures : Fragment;

  return (
    <ReaderLanguage tagAliases={settings.tagAliases} config={settings.i18n} title={settings.siteTitle} description={settings.siteDescription}>
      <ReadingProvider config={settings.readerServices}>
        <Pictures>
          <div
            className="font-body"
            data-qs-layout={settings.theme.layout ?? 'classic'}
            style={{ ...readerFonts(settings.theme), ...readerLayout(settings.theme) }}
          >
            <SiteHeader settings={settings} />
            <main className="bg-background qs-main" id="reader-main" tabIndex={-1}>
              {/* The key keeps a distinct reconciliation boundary. If a route chunk
                  loads late, React retries its children without claiming <main> twice. */}
              <Fragment key="content">{children}</Fragment>
            </main>
            <SiteFooter settings={settings} />
            <BackToTopButton showAfter={settings.backToTop?.showAfter ?? 400} />
          </div>
        </Pictures>
      </ReadingProvider>
    </ReaderLanguage>
  );
}
