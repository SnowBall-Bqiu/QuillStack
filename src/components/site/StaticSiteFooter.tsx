import Link from 'next/link';
import { newsletterLink } from '@/lib/reader-services';
import type { SiteSettings } from '@/lib/types';
import SiteFooter from './SiteFooter';
import type { SiteLinkProps } from './SiteHeader';

function FooterLink(props: SiteLinkProps) {
  return <Link {...props} />;
}

export default function StaticSiteFooter({ settings }: { settings: SiteSettings }) {
  return <SiteFooter settings={settings} newsletterUrl={newsletterLink(settings.readerServices?.newsletterUrl)} Link={FooterLink} />;
}
