import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { loadSiteSettingsSync } from './content-config';
import { categoryBadgeStyle, readerBranding, readerPalette, readerStyles, seasonColors, seasonForMonth, seasonScript } from './reader-appearance';
import { SEASONS } from './types';

const fonts = { bodyFont: 'PT Sans', headlineFont: 'Space Grotesk' };
const media = (path: string) => 'https://api.example' + path;

test('旧配置保持站点原配色和图标，默认模式只采用全站主色', () => {
  assert.equal(readerStyles(fonts), '');
  assert.equal(readerStyles({ ...fonts, season: 'default', seasons: { winter: { primaryColor: '#ff0000' } } }), '');
  assert.equal(readerBranding(undefined, media).faviconUrl, '/favicon.ico');
  assert.equal(readerBranding({ faviconUrl: '/favicon.ico' }, media).faviconUrl, '/favicon.ico');
  assert.match(readerStyles({ ...fonts, primaryColor: '#0080ff' }), /--primary:209\.88 100% 50%/);
});

test('自动模式在浏览器按本地月份应用季节，静态 HTML 同时保留四季', () => {
  const css = readerStyles({ ...fonts, season: 'auto' });
  for (const season of SEASONS) assert.ok(css.includes('html[data-qs-season="' + season + '"]'));
  const year = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'];
  year.forEach((expected, index) => {
    const dataset: { qsSeason?: string } = {};
    runInNewContext(seasonScript, {
      Date: class { getMonth() { return index; } }, document: { documentElement: { dataset } },
    });
    assert.equal(dataset.qsSeason, expected);
    assert.equal(seasonForMonth(index + 1), expected);
  });
});

test('固定季节采用预设或单独的主题色，空头图沿用原有封面', () => {
  for (const season of SEASONS) {
    const preset = readerStyles({ ...fonts, primaryColor: seasonColors[season] });
    assert.equal(readerStyles({ ...fonts, season, primaryColor: '#ffffff' }), preset);
    assert.equal(readerStyles({ ...fonts, season, seasons: { [season]: { primaryColor: '#ffffff', heroImageUrl: '' } } }),
      readerStyles({ ...fonts, primaryColor: '#ffffff' }));
  }
});

test('静态版保留根路径，CMS 仅重写本站 Logo、图标和四季封面', () => {
  const branding = { logoUrl: '/uploads/mark.png', faviconUrl: '/images/favicon.png' };
  assert.deepEqual(readerBranding(branding), branding);
  assert.deepEqual(readerBranding(branding, media), {
    logoUrl: 'https://api.example/uploads/mark.png', faviconUrl: 'https://api.example/images/favicon.png',
  });
  const seasons = { spring: { heroImageUrl: '/images/flower.jpg' }, summer: { heroImageUrl: 'https://cdn.example/sun.jpg' } };
  const css = readerStyles({ ...fonts, season: 'auto', seasons }, media);
  assert.ok(css.includes('url("https://api.example/images/flower.jpg")'));
  assert.ok(css.includes('url("https://cdn.example/sun.jpg")'));
  assert.ok(readerStyles({ ...fonts, season: 'spring', seasons }).includes('url("/images/flower.jpg")'));
  assert.equal(readerBranding({ faviconUrl: 'https://cdn.example/icon.png' }, media).faviconUrl, 'https://cdn.example/icon.png');
});

test('静态样式中的图片路径不可结束 style 标签，非法主题色不生成 CSS', () => {
  const seasons = { spring: { heroImageUrl: '/images/</style>"spring.png' } };
  const css = readerStyles({ ...fonts, season: 'spring', seasons });
  assert.ok(!css.includes('<'));
  assert.ok(css.includes('%3C/style%3E\\"spring.png'));
  assert.equal(readerStyles({ ...fonts, primaryColor: 'red;}' }), '');
});

test('浅色、深色与主色按钮上的文字均保持 4.5 倍以上的对比度', () => {
  const brightness = (hex: string) => {
    const [r, g, b] = hex.match(/../g)!.map(value => parseInt(value, 16) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return r * 0.2126 + g * 0.7152 + b * 0.0722 + 0.05;
  };
  const contrast = (a: string, b: string) => {
    const ratio = brightness(a.slice(1)) / brightness(b.slice(1));
    assert.ok(Math.max(ratio, 1 / ratio) >= 4.5, a + ' ' + b);
  };
  for (const value of [...loadSiteSettingsSync().categories.map(c => c.color), '#fff', '#000', '#3b82f6', '#777', undefined]) {
    const {backgroundColor, color} = categoryBadgeStyle(value);
    if (backgroundColor.startsWith('#')) contrast(backgroundColor, color);
  }
  assert.equal(categoryBadgeStyle('#3b82f6').color, '#000000');
  for (const color of [...Object.values(seasonColors), '#000000', '#ffffff', '#777777', '#eeee00', '#0000ff']) {
    const { primary, foreground, lightText, darkText } = readerPalette(color);
    assert.equal(primary, color);
    contrast(primary, foreground);
    contrast(lightText, '#fafaff');
    contrast(darkText, '#09090b');
  }
});
