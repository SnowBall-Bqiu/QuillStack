import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Client, errorText } from '../api';
import { translate } from './reader-text';
import { Newsletter } from './newsletter';

test('reader errors match the API messages and leave unfamiliar text unchanged', () => {
  for (const message of [
    errorText(new TypeError()), '请求失败（503）', '账号、密码或登录身份不正确',
    '该用户名已被使用', '这个账号或站点已有待审核的申请', '无法回复未公开的评论',
    '人机验证失败或已过期，请重试', '邮件服务暂未配置',
  ]) {
    assert.doesNotMatch(translate(message), /[一-龥]/);
  }
  assert.equal(translate('请求失败（503）'), 'Request failed (503).');
  assert.equal(translate('示例站点'), '示例站点');
  assert.equal(translate('toString'), 'toString');
});

test('subscription confirmation waits for status, cancellation links work without a session', t => {
  const api = new Client({ apiBaseUrl: 'https://api.example', siteUrl: 'https://blog.example' });
  const location = { hash: '#confirm=example' };
  for (const [name, value] of Object.entries({ React, location })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const render = (reader?: string) =>
    renderToStaticMarkup(React.createElement(Newsletter, { api, reader, reload() {} }));
  assert.match(render(), /请先登录/);
  assert.match(render('account'), /正在读取订阅状态/);
  assert.doesNotMatch(render('account'), /确认订阅文章更新/);
  location.hash = '#unsubscribe=example';
  assert.match(render(), /确认退订/);
  assert.match(render('account'), /确认退订/);
  location.hash = '';
  assert.equal(render(), '');
});
