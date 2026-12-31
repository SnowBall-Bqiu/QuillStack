import test from 'node:test';
import assert from 'node:assert/strict';
import { isPortableArticleRouteSegment } from './article-paths';
import { tagAliases } from './tag-aliases';
import { tagLabel, tagSegment, readerCategories } from './taxonomy';
import { tagCounts } from './reader';
import { isoDateTimeSchema } from './types';
import { truncateDescription } from './seo';

test('可移植标签地址保留显示名且不受输入顺序、设备名及大小写影响', () => {
  const names = ['AI','ai','中文','CON.txt','C#','A:B','100%','a b','Foo.','é','e\u0301','~t-test','😀','A'.repeat(240),'1.0','x++','का'];
  const aliases = tagAliases(names);
  const urls = names.map(label => tagSegment(label, aliases));
  assert.deepEqual(aliases,tagAliases([...names].reverse()));
  assert.equal(urls[0],'AI');
  assert.equal(urls[2],'中文');
  assert.equal(urls[7],'a b');
  assert.equal(urls.at(-1), 'का');
  assert.equal(isPortableArticleRouteSegment('का'), true);
  assert.equal(new Set(urls.map(url => url.toUpperCase().normalize())).size,names.length);
  assert.equal(aliases['C#'],'~t-040228846ead4a4195145fe089343cb0894d00a9380176a41a8f6c5ee70b4824');
  assert.deepEqual(urls.map(url => tagLabel(url,aliases)),names);
  assert.ok(urls.every(url => !/[<>:"\\|?*#%]/.test(url) && Buffer.byteLength(url)<=96));
});

test('缺失分类使用只读回退，标签并列顺序与 UTF-8 一致', () => {
  const configured = [{id:'tech',name:'技术',color:'#333'}];
  const categories = readerCategories(configured,['tech','design','DESIGN','bad/slug','CON',undefined]);
  assert.equal(categories.length,2);
  assert.equal(configured.length,1);
  assert.deepEqual(tagCounts([{slug:'abc',title:'abc',publishedAt:'2020-01-01T00:00:00Z',tags:['zeta','甲','😀','alpha','Z','charlie']}]).map(([tag])=>tag), ['Z','alpha','charlie','zeta','甲','😀']);
});

test('保留 ISO 日期的时区和精度，描述不截断代理对', () => {
  assert.equal(isoDateTimeSchema.parse('2024-01-02t10:11:01.12345z'),'2024-01-02T10:11:01.12345Z');
  assert.equal(isoDateTimeSchema.parse('2024-01-02 11:11:10+08:00'),'2024-01-02T11:11:10+08:00');
  assert.throws(() => isoDateTimeSchema.parse('2024-01-02T10:11:01'));
  assert.equal(truncateDescription('a'.repeat(156)+'😀测试一些字符'), 'a'.repeat(156)+'😀...');
});
