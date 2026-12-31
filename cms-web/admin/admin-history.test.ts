import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { AdminHistory, adminHref, leavesEditor, readAdminRoute, tabValue } from './admin-history';
import { sections } from './jump-search';

const home = 'https://example.org/admin/?origin=one&origin=two#work';
function fixture(href = home) {
  const entries: { href: string; state: unknown }[] = [{ href, state: { other: 1 } }];
  let at = 0;
  const location = { get href() { return entries[at].href; } };
  const history = {
    get state() { return entries[at].state; },
    replaceState(state: unknown, _: string, url?: string | URL | null) {
      entries[at] = { state, href: String(url) };
    },
    pushState(state: unknown, _: string, url?: string | URL | null) {
      entries.splice(++at, Infinity, { state, href: String(url) });
    },
    go(delta = 0) {
      at += delta;
      assert.ok(entries[at], 'navigation outside history');
    },
  };
  const router = new AdminHistory({ history, location });
  router.write(router.route, true);
  return { router, history, location, entries };
}

test('十个栏目有稳定的独立地址，保留原路径、重复的其他参数和锚点', () => {
  const names = ['articles', 'settings', 'transfer', 'interaction', 'pages', 'media', 'taxonomy', 'friends', 'preferences', 'plugins'];
  assert.deepEqual(sections.map(item => item.page), names);
  for (const [section, name] of names.entries()) {
    const url = new URL(adminHref(home, { section }));
    assert.equal(url.pathname, '/admin/');
    assert.equal(url.hash, '#work');
    assert.deepEqual(url.searchParams.getAll('origin'), ['one', 'two']);
    assert.equal(url.searchParams.get('page'), name);
    assert.equal(readAdminRoute(url.href).section, section);
  }
});

test('快速跳转只进一次历史，前进后退恢复原字段和面板，手动切换清除目标', () => {
  const { router, history, location, entries } = fixture();
  router.write({ section: 1, jump: { field: 'avatar' } });
  router.select('tab', 'general', true);
  router.select('tab', 'home', true);
  assert.equal(entries.length, 2);
  assert.equal(readAdminRoute(location.href).jump?.field, 'avatar');
  router.select('tab', 'footer');
  router.select('tab', 'footer');
  assert.equal(entries.length, 3);
  assert.equal(new URL(location.href).searchParams.get('focus'), null);
  history.go(-1);
  const back = router.pop(() => assert.fail('同一份设置无需确认'));
  assert.equal(back.tab, 'home');
  assert.equal(back.jump?.field, 'avatar');
  history.go(1);
  assert.equal(router.pop(() => false).tab, 'footer');
  assert.equal((history.state as { other: number }).other, 1);
});

test('媒体存储按页签定位，在本地与 S3 间切换时只记录页签', () => {
  const { router, history, location } = fixture();
  router.write({ section: 8, jump: { field: 's3Bucket' } });
  router.select('storage', 's3', true);
  assert.deepEqual(readAdminRoute(location.href), { section: 8, tab: 'cache', storage: 's3', jump: { field: 's3Bucket' } });
  router.select('storage', 'local');
  assert.deepEqual(readAdminRoute(location.href), { section: 8, tab: 'cache', storage: 'local' });
  history.go(-1);
  assert.equal(router.pop(() => assert.fail('切换存储位置保留表单')).storage, 's3');
});

test('旧缓存链接进入首选项，切换独立表单前保护未保存更改', () => {
  const { router, history, location } = fixture('https://example.org/admin/?page=cache&tab=s3&focus=s3CdnUrl');
  assert.deepEqual(Object.fromEntries(new URL(location.href).searchParams), {
    page: 'preferences', tab: 'cache', storage: 's3', focus: 's3CdnUrl',
  });
  assert.equal(leavesEditor(router.route, { section: 8, jump: { field: 'mediaSize' } }), true);
  router.select('tab', 'media');
  assert.deepEqual(readAdminRoute(location.href), { section: 8, tab: 'media' });
  history.go(-1);
  assert.equal(router.pop(() => false).tab, 'media');
  assert.equal(router.pop(() => assert.fail('恢复时不应再次确认')).tab, 'media');
  history.go(-1);
  assert.equal(router.pop(() => true).storage, 's3');
  router.write({ section: 8, jump: { field: 'mediaFormats' } });
  assert.equal(readAdminRoute(location.href).tab, 'media');
});

test('发件设置与订阅分开定位，未保存时可拦截返回', () => {
  const { router, history, location } = fixture('https://example.org/admin/?page=preferences&tab=newsletter');
  router.select('tab', 'mail');
  assert.deepEqual(readAdminRoute(location.href), { section: 8, tab: 'mail' });
  history.go(-1);
  assert.equal(router.pop(() => false).tab, 'mail');
  assert.equal(router.pop(() => true).tab, 'mail');
  for (const field of ['mail', 'mailTest']) {
    const route = readAdminRoute('https://example.org/admin/?page=preferences&tab=media&focus=' + field);
    assert.equal(route.tab, 'mail');
    assert.equal(leavesEditor(router.route, route), false);
  }
});

test('文章筛选与视图互相独立，浏览器后退不会被本地偏好覆盖', () => {
  const { router, history, location, entries } = fixture();
  const views = [{ id: 'list' }, { id: 'cards' }];
  router.select('view', tabValue(views, router.route.view, 'cards'), true);
  router.select('tab', 'all', true);
  assert.equal(entries.length, 1);
  router.select('tab', 'draft');
  router.select('view', 'list');
  const copied = readAdminRoute(location.href);
  assert.equal(copied.tab, 'draft');
  assert.equal(tabValue(views, copied.view, 'cards'), 'list');
  history.go(-1);
  assert.equal(router.pop(() => false).view, 'cards');
  assert.equal(router.route.tab, 'draft');
  router.write({ section: 3, tab: 'stats' });
  router.select('metric', 'article-views');
  assert.equal(readAdminRoute(location.href).metric, 'article-views');
  router.select('tab', 'comments');
  assert.equal(new URL(location.href).searchParams.has('metric'), false);
  assert.equal(new URL(location.href).searchParams.has('view'), false);
});

test('编辑器区分新文档和名为 new 的现有文档，切预览不会丢编辑状态', () => {
  for (const section of [0, 4]) {
    for (const edit of ['', 'new', '一篇文章-9']) {
      const route = readAdminRoute(adminHref(home, { section, edit, mode: 'preview' }));
      assert.equal(route.edit, edit);
      assert.equal(route.mode, 'preview');
      assert.equal(leavesEditor(route, { ...route, mode: 'edit' }), false);
      assert.equal(leavesEditor(route, { section }), true);
      assert.equal(leavesEditor(route, { section, edit: 'another' }), true);
    }
  }
  const plugin = { id: 'site.tools', page: 'notes' };
  const href = adminHref(home, { section: 9, plugin });
  assert.deepEqual(readAdminRoute(href).plugin, plugin);
  assert.equal(new URL(adminHref(href, { section: 9 })).searchParams.has('tool'), false);
});

test('无效栏目与标签回退，未知的定位字段和无效编辑 ID 不打开表单', () => {
  assert.equal(readAdminRoute(home.replace('origin=one', 'page=unknown')).section, 0);
  assert.equal(tabValue([{ id: 'general' }, { id: 'footer' }], 'bad'), 'general');
  for (const query of ['page=pages&edit=..', 'page=articles&edit=a%2Fb', 'page=settings&edit=new']) {
    assert.equal(readAdminRoute('https://example.org/admin/?' + query).edit, undefined);
  }
  assert.equal(readAdminRoute('https://example.org/admin/?page=settings&focus=unknown').jump, undefined);
});

test('拒绝跨多步历史离开后原样回退，向前离开也可取消且保留整个历史栈', () => {
  const { router, history, location, entries } = fixture();
  router.write({ section: 5 });
  router.write({ section: 1, tab: 'footer' });
  const before = location.href;
  history.go(-2);
  router.pop(() => false);
  assert.equal(location.href, before);
  assert.equal(router.pop(() => assert.fail('恢复动作不应重复确认')).tab, 'footer');
  history.go(-2);
  assert.equal(router.pop(() => true).section, 0);
  history.go(2);
  router.pop(() => false);
  assert.equal(router.pop(() => false).section, 0);
  history.go(2);
  assert.equal(router.pop(() => true).tab, 'footer');
  assert.equal(entries.length, 3);
});

test('编辑器确认返回时越过预览标签，恢复列表且不重复弹窗或添加历史', () => {
  const { router, history, entries } = fixture();
  router.write({ section: 1, tab: 'posts' });
  router.write({ section: 0, tab: 'draft', view: 'cards' });
  router.write({ ...router.route, edit: '23' });
  router.select('mode', 'edit', true);
  router.select('mode', 'preview');
  router.closeDetail();
  const list = router.pop(() => assert.fail('编辑器已确认离开'));
  assert.equal(list.edit, undefined);
  assert.equal(list.tab, 'draft');
  assert.equal(list.view, 'cards');
  history.go(-1);
  assert.equal(router.pop(() => true).section, 1);
  assert.equal(entries.length, 5);

  const direct = fixture('https://example.org/admin/?page=plugins&plugin=test&tool=notes');
  direct.router.closeDetail();
  assert.equal(direct.entries.length, 1);
  assert.equal(direct.location.href, 'https://example.org/admin/?page=plugins');
});
