import { ReaderText } from './ReaderLanguage';
import React from 'react';
import type { FooterSettings, SiteSettings } from '@/lib/types';
import { isFooterHref, isFooterImage } from '@/lib/footer';
import { Anchor, Code, Feather, Mail, Rss } from 'lucide-react';
import type { SiteLinkProps } from './SiteHeader';

type SiteFooterProps = {
  settings: Pick<SiteSettings, 'footer' | 'seo' | 'siteTitle'>;
  rssUrl?: string;
  newsletterUrl?: string;
  media?: (path: string) => string | undefined;
  Link?: 'a' | React.ComponentType<SiteLinkProps>;
};

// CMS data and unsaved previews do not necessarily pass through the static schema.
function visibleLinks(links: FooterSettings['socialLinks']) {
  return links.filter(link => link.label.trim() && isFooterHref(link.href))
    .map(({ id, label, href }) => ({ id, label: label.trim(), href: href.trim() }));
}

// Keep ordinary relative URLs, fragments and non-HTTP links native in static builds.
function FooterLink({ Link = 'a', href, ...props }: SiteLinkProps & Pick<SiteFooterProps, 'Link'>) {
  return href.startsWith('/') ? <Link href={href} {...props}/> : <a href={href} {...props}/>;
}

function FooterLogo({ value, media }: { value: string; media: SiteFooterProps['media'] }) {
  const name = value.trim();
  const Icon = name === 'Feather' ? Feather : name === 'Anchor' ? Anchor : Code;
  return (
    <span aria-hidden className="w-8 h-8 shrink-0 flex items-center justify-center text-foreground">
      {isFooterImage(value) ? (
        <img src={name.startsWith('/') ? media?.(name) ?? name : name}
          alt="" width={20} height={20} className="w-5 h-5 object-contain"/>
      ) : <Icon size={20}/>}
    </span>
  );
}

const socialStyle = 'min-w-9 min-h-9 max-w-full bg-muted hover:bg-secondary transition-colors flex items-center justify-center rounded-md text-muted-foreground font-bold text-center';
const brandStyle = 'flex items-center gap-2 text-xl font-bold font-headline';

export default function SiteFooter({ settings, rssUrl = '/rss.xml', newsletterUrl, media, Link }: SiteFooterProps) {
  const { footer } = settings;
  if (footer.enabled === false) return null;

  const name = footer.brandName.trim();
  const logo = footer.logoIcon ?? 'Code';
  const brandHref = footer.brandHref ?? '/';
  const description = footer.brandDescription.trim();
  const socials = visibleLinks(footer.socialLinks);
  const rssHref = footer.rssHref?.trim() ? footer.rssHref : (settings.seo?.rss?.enabled === false ? '' : rssUrl);
  const showRss = footer.showRss !== false && isFooterHref(rssHref);
  const rssLabel = footer.rssLabel?.trim() || '订阅 RSS';
  const sections = footer.linkSections.map(({ id, title, links }) => ({
    id, title: title.trim(), links: visibleLinks(links),
  })).filter(section => section.links.length);
  const legal = visibleLinks(footer.legalLinks);
  const text = footer.text.trim();
  const madeIn = footer.madeIn.trim();

  const brand = (name || logo.trim()) && <>
    {logo.trim() && <FooterLogo value={logo} media={media}/>}
    {name && <span className="min-w-0"><ReaderText field="footerName">{name}</ReaderText></span>}
  </>;
  const hasBrand = !!(brand || description || socials.length || showRss || newsletterUrl);
  const hasTop = hasBrand || sections.length > 0;
  const hasBottom = !!(text || madeIn || legal.length);
  if (!hasTop && !hasBottom) return null;

  return (
    <footer data-site-footer="" className="bg-background text-foreground mt-16 md:mt-24">
      <div className="container mx-auto px-4">
        <div className="relative bg-card rounded-3xl p-8 md:p-12 overflow-hidden [overflow-wrap:anywhere]">
          {footer.showHalo !== false && (
            <div aria-hidden className="absolute top-0 left-1/2 -translate-x-1/2 w-[150%] h-32 bg-primary/20 blur-3xl rounded-full pointer-events-none opacity-40"/>
          )}

          {hasTop && <div className="relative grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10">
            {hasBrand && <div className="min-w-0 space-y-4 pr-8">
              {brand && (isFooterHref(brandHref)
                ? <FooterLink Link={Link} href={brandHref.trim()} className={brandStyle}
                    aria-label={name ? undefined : settings.siteTitle}>{brand}</FooterLink>
                : <div className={brandStyle}>{brand}</div>)}
              {description && <p className="text-sm text-muted-foreground"><ReaderText field="footerDescription">{description}</ReaderText></p>}
              {(socials.length > 0 || showRss || newsletterUrl) && <div className="flex flex-wrap items-center gap-2 pt-2">
                {socials.map(social => (
                  <a key={social.id} href={social.href} className={socialStyle}>
                    <span className="min-w-0 px-1">{social.label}</span>
                  </a>
                ))}
                {newsletterUrl && <a href={newsletterUrl} rel="noreferrer" className={socialStyle+' gap-2 px-3 text-sm'}>
                  <Mail size={16} aria-hidden/><ReaderText en="Email updates">邮件订阅</ReaderText>
                </a>}
                {showRss && <a href={rssHref.trim()} title={rssLabel} aria-label={rssLabel} className={socialStyle}>
                  <Rss size={20} aria-hidden/>
                </a>}
              </div>}
            </div>}

            {sections.map(section => (
              <div key={section.id} className="min-w-0 space-y-4">
                {section.title && <h3 className="font-semibold text-foreground"><ReaderText>{section.title}</ReaderText></h3>}
                <ul className="space-y-3">
                  {section.links.map(link => (
                    <li key={link.id}>
                      <FooterLink Link={Link} href={link.href} className="text-sm text-muted-foreground hover:text-primary transition-colors">
                        <ReaderText category={link.href.startsWith("/category/") ? link.href.slice(10) : undefined}>{link.label}</ReaderText>
                      </FooterLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>}

          {hasBottom && <div className={hasTop ? 'relative border-t mt-10 pt-6' : 'relative'}>
            <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm text-muted-foreground">
              {(text || madeIn) && <div className="min-w-0 space-y-1 text-center md:text-left">
                {text && <p><ReaderText field="footerText">{text}</ReaderText></p>}
                {madeIn && <p>{madeIn}</p>}
              </div>}
              {legal.length > 0 && <div className="flex flex-wrap justify-center md:justify-end min-w-0 gap-4">
                {legal.map(link => (
                  <FooterLink Link={Link} key={link.id} href={link.href} className="hover:text-primary transition-colors">
                    <ReaderText category={link.href.startsWith("/category/") ? link.href.slice(10) : undefined}>{link.label}</ReaderText>
                  </FooterLink>
                ))}
              </div>}
            </div>
          </div>}
        </div>
      </div>
      <div aria-hidden className="h-12"/>
    </footer>
  );
}
