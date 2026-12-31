import assert from 'node:assert/strict';
import test from 'node:test';
import { languagesSchema } from './types';
import { englishText } from '../components/site/ReaderLanguage';

test('Language settings support translated labels and distinguish article slugs from URLs', () => {
  const sample = {
    enabled:true, defaultLanguage:'en',
    en:{siteTitle:'My Journal', navigation:[{id:'about',label:'About'}]},
    posts:[{zh:'久别重逢', en:'reunion'}],
  };
  assert.deepEqual(languagesSchema.parse(sample), sample);
  assert.equal(languagesSchema.safeParse({...sample,defaultLanguage:'fr'}).success,false);
  for (const posts of [
    [{zh:'hello',en:'hello'}],
    [{zh:'hi',en:'hello'},{zh:'hello',en:'world'}],
    [{zh:'hi',en:'../foo'}],
    [{zh:'hi',en:'https://third.example/'}],
  ]) assert.equal(languagesSchema.safeParse({...sample,posts}).success,false);
});

test('Built-in navigation and search labels translate without rewriting custom or unknown text', () => {
  assert.equal(englishText('归档'),'Archives');
  assert.equal(englishText('找到 12 篇相关文章'),'12 results');
  assert.equal(englishText('我的站点'),'我的站点');
  assert.equal(englishText('constructor'),'constructor');
});
