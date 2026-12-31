import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { searchJumps, sections } from './jump-search';

test('空搜索只显示原有栏目，保留快捷入口和顺序', () => {
  const menu = searchJumps('   ');
  assert.equal(menu.length, sections.length);
  assert.ok(menu.every(item => !item.field));
  assert.equal(menu[0].label, '文章管理');
  assert.equal(searchJumps('友链')[0].label, '友情链接');
  assert.equal(searchJumps('申请审核')[0].field, 'friendReviews');
  assert.equal(searchJumps('允许读者申请友链')[0].field, 'interaction-friendRequests');
  assert.equal(searchJumps('设置')[0].label, '站点设置');
  assert.deepEqual(searchJumps('未登记的配置名'), []);
});

test('作者头像和首页头像是不同配置，字段名称排在栏目别名前面', () => {
  const fields = searchJumps('头像');
  assert.deepEqual(fields.map(item => [item.label, item.field]), [
    ['作者头像', 'avatar'], ['首页头像', 'photo'],
    ['首页头像替代文字', 'photoHint'], ['作者头像替代文字', 'avatarHint'],
  ]);
  assert.ok(fields.every(item => sections[item.id].label === '站点设置' && item.group === '首页与作者'));
  const author = searchJumps('作者').map(item => item.label);
  assert.ok(author.includes('作者头像') && author.indexOf('作者头像') < author.indexOf('站点设置'));
  for (const query of ['作者头像', ' 作者  头像 ', '作者头像配置项', '个人头像', '站点设置 › 作者头像']) {
    assert.equal(searchJumps(query)[0]?.field, 'avatar', query);
  }
});

test('支持搜索路径、别名和全半角英文', () => {
  assert.deepEqual(searchJumps('站点设置 头像').map(item => item.field), ['avatar', 'photo', 'photoHint', 'avatarHint']);
  assert.deepEqual(searchJumps('ＲｓＳ'), searchJumps('RSS'));
  assert.equal(searchJumps('ＲｓＳ')[0].field, 'rss');
  assert.equal(searchJumps('启用 ＲｓＳ 订阅')[0].field, 'rss');
  assert.equal(searchJumps('ＲｓＳ 标题')[0].field, 'rssTitle');
  assert.equal(searchJumps('ＲｓＳ 简介')[0].field, 'rssDescription');
  assert.equal(searchJumps('CAP cdn')[0].label, 'Cap 组件资源来源');
  assert.equal(searchJumps('友链 邮箱')[0].field, 'email');
  assert.equal(searchJumps('子菜单')[0].field, 'navigation');
});

test('站点外观区分导航和页脚图标，并可直接定位到每个季节的设置', () => {
  assert.equal(searchJumps('站点外观 Logo')[0].field, 'logoUrl');
  assert.equal(searchJumps('favicon')[0].field, 'faviconUrl');
  assert.equal(searchJumps('默认强调色')[0].field, 'primaryColor');
  assert.equal(searchJumps('四季')[0].field, 'season');
  for (const [key, label] of [['spring', '春季'], ['summer', '夏季'], ['autumn', '秋季'], ['winter', '冬季']]) {
    assert.equal(searchJumps(label + '强调色')[0].field, key + 'Color');
    assert.equal(searchJumps(label + '头图')[0].field, key + 'Hero');
  }
});

test('对象存储与本地目录能分别定位，保留原媒体存储入口', () => {
  for (const [term, field] of [
    ['存储设置', 'mediaStorage'], ['存储目录', 'localDirectory'], ['CMS_MEDIA_DIR', 'localDirectory'],
    ['对象存储', 's3Endpoint'], ['S3', 's3Endpoint'], ['Bucket', 's3Bucket'], ['路径式', 's3PathStyle'],
    ['CDN', 's3CdnUrl'], ['S3 CDN', 's3CdnUrl'], ['图片加速', 's3CdnUrl'],
    ['Secret Access Key', 's3Secret'], ['区域', 's3Region'], ['对象前缀', 's3Prefix'],
  ]) {
    const target = searchJumps(term)[0];
    assert.equal(sections[target.id].page, 'preferences');
    assert.equal(target.field, field);
  }
});

test('媒体库上传限制与缓存设置都能通过首选项快速定位', () => {
  for (const [query, field] of [
    ['首选项', undefined], ['媒体库设置', 'mediaFormats'], ['上传大小', 'mediaSize'],
    ['首选项 图片格式', 'mediaFormats'], ['缓存与存储', 'cacheStorage'], ['缓存开关', 'enabled'],
    ['邮件订阅', 'newsletter'], ['SMTP', 'mail'], ['宝塔发件 API', 'mail'], ['测试邮件', 'mailTest'],
  ] as const) {
    const result = searchJumps(query)[0];
    assert.equal(sections[result.id].page, 'preferences');
    assert.equal(result.field, field);
  }
});

test('页脚详情和站内订阅源能分别跳转', () => {
  assert.equal(searchJumps('页脚')[0].field, 'footerEnabled');
  assert.equal(searchJumps('页脚 Logo')[0].field, 'footerLogo');
  assert.equal(searchJumps('页脚设置 版权声明')[0].field, 'copyright');
  assert.equal(searchJumps('页脚 RSS')[0].field, 'footerRss');
  assert.equal(searchJumps('站点设置 服务商')[0].field, 'footerSections');
});

test('每个配置项都能按显示名称直接命中，目标在所属栏目中唯一', () => {
  sections.forEach((section, id) => {
    const targets = new Set<string>();
    for (const entry of section.fields ?? []) {
      assert.ok(!targets.has(entry.field), section.label + '/' + entry.field);
      targets.add(entry.field);
      const first = searchJumps(entry.label)[0];
      assert.equal(first?.id, id, entry.label);
      assert.equal(first?.field, entry.field, entry.label);
    }
  });
});
