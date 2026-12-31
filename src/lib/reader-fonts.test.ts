import assert from 'node:assert/strict';
import test from 'node:test';
import { readerFonts, readerFontUrls } from './reader';

test('font variants follow the family when the two roles are swapped', () => {
  const theme = { bodyFont: 'Space Grotesk', headlineFont: 'PT Sans' };
  const requests = readerFontUrls(theme).map(url => new URL(url).searchParams.get('family'));
  assert.deepEqual(requests, ['Space Grotesk:wght@300..700', 'PT Sans:ital,wght@0,400;0,700;1,400;1,700']);
});

test('a shared Chinese family is loaded once without italic variants', () => {
  const theme = { bodyFont: 'Noto Sans SC', headlineFont: 'Noto Sans SC' };
  const urls = readerFontUrls(theme);
  assert.equal(urls.length, 1);
  assert.equal(new URL(urls[0]).searchParams.get('family'), 'Noto Sans SC:wght@300..700');
});

test('system families are unquoted CSS keywords with no web font request', () => {
  const theme = { bodyFont: 'system-ui', headlineFont: 'serif' };
  assert.deepEqual(readerFontUrls(theme), []);
  assert.deepEqual(readerFonts(theme), { '--reader-body': 'system-ui', '--reader-title': 'serif' });
});

test('custom names and regular-only fonts use separate requests without assumed variants', () => {
  const theme = { bodyFont: ' Open Sans ', headlineFont: 'ZCOOL XiaoWei' };
  assert.deepEqual(readerFonts(theme), { '--reader-body': '"Open Sans"', '--reader-title': '"ZCOOL XiaoWei"' });
  assert.deepEqual(readerFontUrls(theme).map(url => new URL(url).searchParams.get('family')), ['Open Sans', 'ZCOOL XiaoWei']);
});

test('invalid names use the same defaults for CSS and downloads', () => {
  const theme = { bodyFont: '   ', headlineFont: 'One, Two' };
  const defaults = { bodyFont: 'PT Sans', headlineFont: 'Space Grotesk' };
  assert.deepEqual(readerFonts(theme), readerFonts(defaults));
  assert.deepEqual(readerFontUrls(theme), readerFontUrls(defaults));
});
