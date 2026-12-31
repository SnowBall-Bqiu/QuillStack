import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultImmediate, localTime, openImmediate, publicationDate, rememberDate } from './publication-date';

const now = new Date('2026-06-15T12:01:30.785+08:00');
const initial = { id: '', draft: true, publishedAt: '2026-06-15T12:01:03.127+08:00' };

test('首次即时发布取提交毫秒，晚于同一分钟内刚确认的订阅', () => {
  const immediate = defaultImmediate(initial, false, now.getTime());
  assert.equal(immediate, true);
  const timestamp = publicationDate(initial, localTime(initial.publishedAt), immediate, false, now);
  assert.equal(Date.parse(timestamp), now.getTime());
  assert.ok(Date.parse(timestamp) > Date.parse('2026-06-15T12:01:10+08:00'));
});

test('旧草稿首次即时发布使用提交时刻，保存草稿和指定回填日期不改为现在', () => {
  const draft = { id:'demo', draft:true, publishedAt:'2025-05-01T11:23:21.429+09:00' };
  const date = localTime(draft.publishedAt);
  assert.equal(defaultImmediate(draft, false, now.getTime()), true);
  assert.equal(Date.parse(publicationDate(draft, date, true, false, now)), now.getTime());
  assert.equal(publicationDate(draft, date, true, true, now), draft.publishedAt);
  assert.equal(publicationDate(draft, date, false, false, now), draft.publishedAt);
  const past = '2024-05-01T13:40';
  assert.equal(Date.parse(publicationDate(initial, past, false, false, now)), Date.parse(past));
});

test('定时、已发布内容和独立页面保留原时区与时间', () => {
  const future = { id:'scheduled', draft:true, publishedAt:'2027-11-04T08:50:22.285-05:00' };
  const live = { ...initial, id:'live', draft:false };
  for (const item of [future, live]) {
    const immediate = defaultImmediate(item, false, now.getTime());
    assert.equal(immediate, false);
    assert.equal(publicationDate(item, localTime(item.publishedAt), immediate, false, now), item.publishedAt);
  }
  assert.equal(defaultImmediate(initial, true, now.getTime()), false);
  const scheduled = '2027-01-01T12:10';
  assert.equal(Date.parse(publicationDate(initial, scheduled, false, false, now)), Date.parse(scheduled));
});

test('同一浏览器重新打开手动回填日期的草稿时保留选择，其他站点和变更后的日期不受影响', () => {
  const draft = { id:'demo', draft:true, publishedAt:'2020-01-01T08:15:00+08:00' };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable:true,
    value:{ getItem:data.get.bind(data), setItem:data.set.bind(data), removeItem:data.delete.bind(data) },
  });
  try {
    rememberDate(draft, false, 'A');
    assert.equal(openImmediate(draft, false, 'A'), false);
    assert.equal(openImmediate(draft, false, 'B'), true);
    assert.equal(openImmediate({ ...draft, publishedAt:'2020-02-01T08:15:00+08:00' }, false, 'A'), true);
    rememberDate({ ...draft, draft:false }, false, 'A');
    assert.equal(data.size, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
