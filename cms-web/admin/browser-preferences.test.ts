import test from 'node:test';
import assert from 'node:assert/strict';
import { preference, setPreference } from './browser-preferences';

test('禁止访问 localStorage 时保持本次工作区的偏好设置', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{ configurable:true, get(){ throw new Error('SecurityError'); } });
  try {
    assert.equal(preference('qs.rail'),null);
    setPreference('qs.rail','compact');
    setPreference('qs.view','cards');
    assert.equal(preference('qs.rail'),'compact');
    assert.equal(preference('qs.view'),'cards');
  } finally {
    if (previous) Object.defineProperty(globalThis,'localStorage',previous);
    else Reflect.deleteProperty(globalThis,'localStorage');
  }
});
