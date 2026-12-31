import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryLabel, sectionTitle, articleLocale, defaultLocale, effectiveModified, readerDate, readerIdentity } from './reader-locale';
import { loadSiteSettingsSync } from './content-config';

test('language of paired posts is independent of default controls and translated author', () => {
  const i18n = {enabled:true,defaultLanguage:'en' as const,posts:[{zh:'cn',en:'english'}],
    en:{siteTitle:'My Site', author:'Author', siteDescription:'Description'}};
  assert.equal(defaultLocale(i18n), 'en');
  assert.equal(articleLocale(i18n,'cn'), 'zh-CN');
  assert.equal(articleLocale(i18n,'english'), 'en');
  assert.equal(articleLocale({...i18n,enabled:false},'english'), 'zh-CN');
  const settings = {...loadSiteSettingsSync(), i18n};
  assert.deepEqual(readerIdentity(settings), {language:'en',title:'My Site',author:'Author',description:'Description'});
  assert.equal(readerIdentity(settings, 'zh-CN').author, settings.author.name);
  assert.equal(readerDate('2026-01-01T01:00:00+08:00','en'), 'January 1, 2026');
});

test('publication date sets the earliest public modification instant', () => {
  const publishedAt='2026-12-26T09:00:00+08:00';
  assert.equal(effectiveModified({publishedAt,updatedAt:'2026-12-26T00:30:00Z'}),publishedAt);
  assert.equal(effectiveModified({publishedAt,updatedAt:'2026-12-26T01:30:00Z'}),'2026-12-26T01:30:00Z');
  assert.equal(effectiveModified({publishedAt}),publishedAt);
});

test('built-in section names, translated categories and missing categories share the reader locale', () => {
  const config={enabled:true,defaultLanguage:'en' as const,en:{categories:[{id:'tech',label:'Technology'}]}};
  const titles=['Archives','About','Categories','Friends','Tags','Search'];
  assert.deepEqual(['archives','about','category','friends','tags','search'].map(s=>sectionTitle(config, '/'+s)), titles);
  assert.equal(sectionTitle(undefined,'/search'), '搜索');
  assert.equal(sectionTitle(config,'/plugin-page'), undefined);
  assert.equal(categoryLabel(config, 'tech', '技术'), 'Technology');
  assert.equal(categoryLabel(config, 'unknown', '原始分类'), '原始分类');
  assert.equal(categoryLabel(config, 'design', '未分类（design）'), 'Uncategorized (design)');
});
