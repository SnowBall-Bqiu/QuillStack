import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SiteFooter from '../components/site/SiteFooter';
import { footerSettingsSchema, seoSettingsSchema, type FooterSettings } from './types';

const legacy = footerSettingsSchema.parse({
  text: '版权', madeIn: '署名', brandName: '示例', brandDescription: '介绍',
  socialLinks: [], legalLinks: [], linkSections: [],
});
const noFeed = seoSettingsSchema.parse({
  siteUrl: 'https://blog.example', fallbackOgImage: '/fallback.png', rss: { enabled: false },
});
type Props = Omit<ComponentProps<typeof SiteFooter>, 'settings'>;
function render(footer: Partial<FooterSettings>, props: Props = {}, seo?: typeof noFeed) {
  return renderToStaticMarkup(createElement(SiteFooter, {
    settings: { siteTitle: '示例站点', footer: { ...legacy, ...footer }, seo }, ...props,
  }));
}

test('legacy footer defaults, independent visibility controls and empty content', () => {
  const html = render({});
  assert.match(html, /<footer data-site-footer/);
  assert.match(html, /blur-3xl/);
  assert.match(html, /href="\/"/);
  assert.match(html, /lucide-code/);
  assert.match(html, /href="\/rss.xml" title="订阅 RSS" aria-label="订阅 RSS"/);
  assert.equal(render({ enabled: false }), '');
  const simple = render({ brandHref: '', logoIcon: '', showHalo: false, showRss: false });
  assert.match(simple, /示例/);
  assert.doesNotMatch(simple, /<a |<svg|<img|blur-3xl/);
  assert.equal(render({ logoIcon: '', brandName: ' ', brandDescription: '', showRss: false, text: '', madeIn: '' }), '');
});

test('built-in and explicit RSS links follow different settings', () => {
  const rssUrl = 'https://api.example/rss.xml';
  const external = { rssHref: 'https://feed.example/feed', rssLabel: '关注更新' };
  assert.match(render({ rssHref: '', rssLabel: ' ' }, { rssUrl }), /https:\/\/api.example\/rss.xml" title="订阅 RSS"/);
  assert.doesNotMatch(render({ rssHref: '' }, { rssUrl }, noFeed), /rss.xml/);
  assert.match(render(external, { rssUrl }, noFeed), /feed.example\/feed" title="关注更新" aria-label="关注更新"/);
  assert.doesNotMatch(render({ ...external, showRss: false }, { rssUrl }), /feed.example|rss.xml/);
});

test('only root-relative logo images use CMS media resolution', () => {
  const media = (path: string) => 'https://api.example' + path;
  const local = { logoIcon: '/uploads/mark.png' };
  assert.match(render(local), /<img src="\/uploads\/mark.png"/);
  assert.match(render(local, { media }), /<img src="https:\/\/api.example\/uploads\/mark.png"/);
  assert.match(render({ logoIcon: 'https://cdn.example/logo.png' }, { media }), /<img src="https:\/\/cdn.example\/logo.png"/);
  assert.match(render({ logoIcon: 'Feather' }), /lucide-feather/);
  assert.match(render({ logoIcon: 'Anchor' }), /lucide-anchor/);
  assert.match(render({ logoIcon: 'LegacyIcon' }), /lucide-code/);
  assert.doesNotMatch(render({ logoIcon: '//invalid.example/icon.svg' }, { media }), /<img/);
});

test('untitled and additional columns keep their links, empty rows and groups disappear', () => {
  const destinations = ['/archives', 'relative/path', '#about', '?page=2', 'https://example.com', 'mailto:a@example.com', 'tel:123'];
  const linkSections = destinations.map((href, index) => ({
    id: String(index), title: ' ', links: [{ id: 'a', label: '条目 ' + index, href }],
  }));
  const long = '示例'.repeat(40);
  const html = render({
    linkSections: [...linkSections, { id: 'empty', title: '空分组', links: [{ id: 'empty', label: ' ', href: '/' }] }],
    socialLinks: [{ id: 'long', label: long, href: '#social' }],
    legalLinks: [{ id: 'empty', label: '空地址', href: ' ' }],
  });
  assert.equal((html.match(/<ul/g) || []).length, destinations.length);
  for (const href of destinations) assert.ok(html.includes('href="' + href + '"'));
  assert.ok(html.includes(long));
  assert.doesNotMatch(html, /<h3|空分组|空地址/);
});

test('static schema and unparsed CMS previews reject invalid destinations across all link types', () => {
  for (const href of ['ftp://example.com', '//example.com', '/bad\\path', 'data:text/plain,example', '123:bad', '/a\u0080b']) {
    const link = { id: 'invalid', label: '不显示', href };
    const fields = [
      { logoIcon: href }, { brandHref: href }, { rssHref: href }, { socialLinks: [link] }, { legalLinks: [link] },
      { linkSections: [{ id: 'a', title: '', links: [link] }] },
    ];
    for (const field of fields) {
      assert.equal(footerSettingsSchema.safeParse({ ...legacy, ...field }).success, false);
      assert.ok(!render(field).includes(href));
    }
  }
});
