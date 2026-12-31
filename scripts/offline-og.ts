import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { escapeXml } from '../src/lib/discovery';
import type { OgImageSettings } from '../src/lib/types';

const width = 1200;
const height = 630;


type Card = {
  filename: string;
  label: string;
  title: string;
  description: string;
  footer: string;
  accent?: string;
};

// Draw locally with libvips / Pango. Neither the avatar host nor a font CDN
// is required to publish a site. The build environment supplies CJK fonts.
export async function renderOfflineCard(output: string, card: Card, style: OgImageSettings) {
  await writeFile(path.join(output, card.filename), await renderOfflineBytes(card, style));
}

export async function renderOfflineBytes(card: Card, style: OgImageSettings) {
  const primary = escapeXml(card.accent ?? style.primaryColor);
  const backdrop = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="${escapeXml(style.backgroundColor)}"/>
      <stop offset="1" stop-color="${escapeXml(style.gradientEndColor)}"/>
    </linearGradient></defs>
    <rect width="1200" height="630" fill="url(#bg)"/>
    <rect x="72" y="68" width="12" height="32" rx="6" fill="${primary}"/>
    <path d="M72 516 H1128" stroke="${primary}" opacity="0.45" stroke-width="2"/>
    <circle cx="1115" cy="565" r="11" fill="${primary}"/>
  </svg>`);

  const layers: sharp.OverlayOptions[] = [];
  async function label(value: string, color: string, size: number, top: number,
    maxHeight: number, length: number, left = 72, bold = false) {
    const chars = Array.from(value.trim().replace(/\s+/g, ' '));
    if (!chars.length) return;
    const clipped = chars.length > length ? chars.slice(0, length).join('') + '…' : chars.join('');
    const text = `<span foreground="${escapeXml(color)}">${escapeXml(clipped)}</span>`;
    const font = `sans-serif ${bold ? 'bold ' : ''}${size}`;
    const input = await sharp({ text: { text, font, width: 1020, rgba: true, wrap: 'word-char', spacing: 8 } })
      .resize({ width: 1020, height: maxHeight, fit: 'inside', withoutEnlargement: true })
      .png().toBuffer();
    layers.push({ input, left, top });
  }

  try {
    await label(card.label, style.secondaryTextColor, 26, 70, 42, 42, 104);
    await label(card.title, style.textColor, 64, 170, 180, 44, 72, true);
    await label(card.description, style.secondaryTextColor, 29, 388, 88, 65);
    await label(card.footer, style.tertiaryTextColor, 24, 550, 40, 52);
  } catch (cause) {
    // Minimal container images sometimes have no system fonts at all.
    if (!(cause instanceof Error) || !/text:|font|pango/i.test(cause.message)) throw cause;
    console.warn('系统字体不可用，使用图形分享卡片。建议在构建环境中安装中文字体。');
    layers.length=0;
    const input=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300">
      <g fill="none" stroke="${primary}" stroke-width="18" stroke-linecap="round" stroke-linejoin="round">
        <path d="M65 232V160L167 58A53 53 0 0 1 242 133L143 232Z"/>
        <path d="M41 256L179 118M185 190H107"/>
      </g></svg>`);
    layers.push({input,left:450,top:145});
  }
  return sharp(backdrop).composite(layers).jpeg({ quality: 90 }).toBuffer();
}
