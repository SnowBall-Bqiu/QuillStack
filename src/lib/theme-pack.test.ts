import test from 'node:test';
import assert from 'node:assert/strict';
import { applyThemePack, makeThemePack, readerLayout } from './theme-pack';
import { themeSettingsSchema, articleMetadataSchema } from './types';

const classic = {
  bodyFont: 'system-ui',
  headlineFont: 'serif',
  private: 'hidden',
  season: 'winter' as const,
  seasons: { winter: { primaryColor: '#225566' } },
};
test('layout packs are declarative, portable and preserve unrelated site settings', () => {
  const pack = makeThemePack(classic);
  assert.equal(pack.layout, 'classic');
  assert.doesNotMatch(JSON.stringify(pack), /winter|hidden|private/);
  const journal = applyThemePack(classic, {
    ...pack,
    layout: 'journal',
    cardRadius: 0,
    readingWidth: 720,
    cardGap: 18,
  });
  assert.equal(journal.seasons, classic.seasons);
  assert.equal(journal.private, 'hidden');
  assert.equal((readerLayout(journal) as Record<string, string>)['--qs-card-radius'], '0px');
  assert.deepEqual(makeThemePack(applyThemePack(journal, pack)), pack);
  assert.equal(themeSettingsSchema.parse({ ...classic, layout: 'compact' }).layout, 'compact');
  for (const extra of [
    { format: 'theme' },
    { version: 0 },
    { layout: 'other' },
    { cardRadius: 29 },
    { cardGap: 8.5 },
    { readingWidth: 400 },
    { bodyFont: 'x; background:red' },
    { headlineFont: 'url(test)' },
    { primaryColor: 'red' },
    { css: 'body{}' },
    { js: 'alert(1)' },
  ]) {
    assert.throws(() => applyThemePack(classic, { ...pack, ...extra }));
  }
});

test('legacy posts have no explicit template, new posts accept only known views', () => {
  const original = {
    id: '1',
    title: 'Test',
    slug: 'one',
    excerpt: '',
    publishedAt: '2020-01-01T00:00:00Z',
    contentPath: 'content/doc/one.md',
  };
  assert.equal(articleMetadataSchema.parse(original).pageTemplate, undefined);
  for (const pageTemplate of ['article', 'docs', 'product'])
    assert.equal(
      articleMetadataSchema.parse({ ...original, pageTemplate }).pageTemplate,
      pageTemplate,
    );
  assert.throws(() => articleMetadataSchema.parse({ ...original, pageTemplate: '../file' }));
});
