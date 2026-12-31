import { isFooterImage } from './footer';
import type { Season, SiteBrandingSettings, ThemeSettings } from './types';

export const seasonColors = {
  spring: '#32966F', summer: '#168CB8', autumn: '#C96B30', winter: '#657FCB',
} satisfies Record<Season, string>;

const months: Season[] = [
  'winter', 'winter', 'spring', 'spring', 'spring', 'summer',
  'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter',
];
export const seasonForMonth = (month: number) => months[month - 1];
// Only the calendar is embedded, never user input or the static build date.
export const seasonScript = 'document.documentElement.dataset.qsSeason=' +
  JSON.stringify(months) + '[new Date().getMonth()]';

const hex = /^#[\da-f]{6}$/i;
function rgb(color: string) {
  return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
}
function mix(color: string, target: string, amount: number) {
  const end = rgb(target);
  return '#' + rgb(color).map((v, i) =>
    Math.round(v + (end[i] - v) * amount).toString(16).padStart(2, '0')).join('');
}

// The shared Tailwind theme consumes space-separated HSL channels.
function channels(color: string) {
  const [r, g, b] = rgb(color).map(value => value / 255);
  const hi = Math.max(r, g, b);
  const lo = Math.min(r, g, b);
  const d = hi - lo;
  const l = (hi + lo) / 2;
  const h = !d ? 0 : hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const s = !d ? 0 : d / (1 - Math.abs(2 * l - 1));
  return [((h + 6) % 6) * 60, s * 100, l * 100]
    .map((v, index) => Number(v.toFixed(2)) + (index ? '%' : '')).join(' ');
}

function luminance(color: string) {
  const [r, g, b] = rgb(color).map(v => v / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Preserve the exact fill, but tune text and focus rings for each surface.
function ink(primary: string, dark: boolean) {
  const target = dark ? '#ffffff' : '#000000';
  for (let step = 0; step < 20; step++) {
    const color = mix(primary, target, step / 20);
    if (dark ? luminance(color) >= 0.22 : luminance(color) <= 0.15) return color;
  }
  return target;
}

export function categoryBadgeStyle(value?: string) {
  const raw = value?.trim() || '#808080';
  const color = /^#[0-9a-f]{3}$/i.test(raw) ? raw.replace(/[0-9a-f]/gi, v => v + v) : raw;
  if (!hex.test(color)) {
    // Keep custom CSS colors as the outline, with a theme-aware opaque text surface.
    return { borderColor: raw, color: 'hsl(var(--foreground))', backgroundColor: 'hsl(var(--background))' };
  }
  return { backgroundColor: color, color: contrastText(color) };
}

function contrastText(color: string) {
  return luminance(color) >= 0.179 ? '#000000' : '#ffffff';
}

export function readerPalette(color: string) {
  const primary = hex.test(color) ? color : '#F6B055';
  const foreground = contrastText(primary);
  return { primary, foreground, lightText: ink(primary, false), darkText: ink(primary, true) };
}

type Media = (path: string) => string | undefined;
function image(value?: string, media?: Media) {
  if (!value || !isFooterImage(value)) return;
  return media && value.startsWith('/') ? media(value) : value;
}

export function readerBranding(branding?: SiteBrandingSettings, media?: Media) {
  return {
    logoUrl: image(branding?.logoUrl, media),
    faviconUrl: image(branding?.faviconUrl, branding?.faviconUrl === '/favicon.ico' ? undefined : media) || '/favicon.ico',
  };
}

function rules(selector: string, primary: string, hero?: string) {
  const { foreground, lightText, darkText } = readerPalette(primary);
  // The stylesheet can be inlined in a static <head>. Keep URLs inside a
  // quoted CSS string, including when a configured path contains HTML.
  const background = hero ? '--reader-hero:url(' +
    JSON.stringify(hero.replaceAll('<', '%3C').replaceAll('>', '%3E')) + ');' : '';
  return selector + '{--primary:' + channels(primary) + ';--primary-foreground:' + channels(foreground) +
    ';--reader-ink:' + channels(lightText) + ';--ring:var(--reader-ink);--accent:' +
    channels(mix(primary, '#ffffff', 0.84)) + ';' + background + '}' +
    selector + '.dark{--reader-ink:' + channels(darkText) + ';--accent:' +
    channels(mix(primary, '#09090b', 0.78)) + '}';
}

export function accentRules(color: string) {
  return hex.test(color) ? rules('html:root[data-qs-reading]', color) : '';
}

export function readerStyles(theme: ThemeSettings, media?: Media) {
  function seasonal(season: Season, selector: string) {
    const custom = theme.seasons?.[season];
    const primary = custom?.primaryColor;
    return rules(selector, primary && hex.test(primary) ? primary : seasonColors[season],
      image(custom?.heroImageUrl, media));
  }
  if (theme.season === 'auto') {
    return (Object.keys(seasonColors) as Season[])
      .map(season => seasonal(season, 'html[data-qs-season="' + season + '"]')).join('');
  }
  if (theme.season && theme.season !== 'default' && Object.hasOwn(seasonColors, theme.season)) {
    return seasonal(theme.season, 'html:root');
  }
  return theme.primaryColor && hex.test(theme.primaryColor) ? rules('html:root', theme.primaryColor) : '';
}
