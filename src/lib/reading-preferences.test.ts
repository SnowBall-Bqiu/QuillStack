import { strict as assert } from 'node:assert';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  lineNumbers,
  readingDefaults,
  readingLayoutScript,
  readingStorage,
  readPreferences,
} from './reading-preferences';
import { accentRules } from './reader-appearance';

test('reading settings are bounded, portable and cannot inject styles', () => {
  for (const raw of [
    null,
    'null',
    '{',
    '{"mode":"red","lineHeight":"2","fontSize":999,"color":"red}</style>","numbers":1}',
  ]) {
    assert.deepEqual(readPreferences(raw), readingDefaults);
  }
  const value = {
    ...readingDefaults,
    color: '#e34589',
    fontSize: 22,
    lineHeight: 2.25,
    numbers: true,
    contents: 'left',
    mode: 'paper',
    code: 'night',
  };
  assert.deepEqual(readPreferences(JSON.stringify(value)), value);
  assert.match(accentRules(value.color), /--primary:/);
  assert.equal(accentRules('#fff000</style>'), '');
});

test('line numbers do not add an extra line for a closing newline', () => {
  assert.equal(lineNumbers('甲\n\n乙\n'), '1\n2\n3');
  assert.equal(lineNumbers('  x  '), '1');
});

test('the first paint and the interactive reader agree on text geometry, including invalid storage', () => {
  for (const raw of [
    null,
    'null',
    '{',
    '{"fontSize":26,"lineHeight":2.5}',
    '{"fontSize":14,"lineHeight":1.4}',
    '{"fontSize":15.5,"lineHeight":1.748}',
    '{"fontSize":99,"lineHeight":"2"}',
    '{"fontSize":"1rem;display:none","lineHeight":3,"color":"red"}',
  ]) {
    const applied: Record<string, string> = {
      '--qs-font-size': '1rem',
      '--qs-line-height': '1.75',
    };
    const style = {
      setProperty(name: string, value: string) {
        applied[name] = value;
      },
    };
    let requested = '';
    runInNewContext(readingLayoutScript, {
      document: { documentElement: { style } },
      localStorage: {
        getItem(key: string) {
          requested = key;
          return raw;
        },
      },
    });
    const expected = readPreferences(raw);
    assert.equal(requested, readingStorage);
    assert.deepEqual(applied, {
      '--qs-font-size': expected.fontSize / 16 + 'rem',
      '--qs-line-height': String(expected.lineHeight),
    });
  }
  assert.doesNotThrow(() =>
    runInNewContext(readingLayoutScript, {
      localStorage: {
        getItem() {
          throw new Error('Storage disabled');
        },
      },
    }),
  );
});

// The test runner uses classic JSX for components compiled by Next in production.
function enableJsx(t: TestContext) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'React', prior);
    else Reflect.deleteProperty(globalThis, 'React');
  });
}

test('a product cover reserves the same box for both original and fill-positioned images', async (t) => {
  enableJsx(t);
  const { default: PostHeader } = await import('../components/site/PostHeader');
  const { default: NextPictures } = await import('../components/site/NextPictures');
  const header = React.createElement(PostHeader, {
    article: {
      pageTemplate: 'product',
      title: 'Example',
      slug: 'example',
      publishedAt: '2026-01-01',
      imageUrl: '/images/example.png',
    },
  });
  const original = renderToStaticMarkup(header);
  const optimized = renderToStaticMarkup(React.createElement(NextPictures, { children: header }));
  assert.match(optimized, /data-nimg="fill"/);
  for (const html of [original, optimized]) {
    const box = html.match(/<picture class="([^"]+)"/)?.[1].split(' ') ?? [];
    assert.ok(box.includes('relative'));
    assert.ok(box.includes('aspect-[16/10]'));
    assert.match(html, /href="#reader-body-example"/);
  }
});

test('the native navigation keeps nested destinations and the hidden top button cannot take focus', async (t) => {
  enableJsx(t);
  const { default: SiteHeader } = await import('../components/site/SiteHeader');
  const { default: BackToTopButton } = await import('../components/site/BackToTopButton');
  const html = renderToStaticMarkup(
    React.createElement(SiteHeader, {
      settings: {
        siteTitle: 'Test',
        theme: { bodyFont: 'serif', headlineFont: 'serif' },
        navigation: [
          {
            id: 'parent',
            label: '阅读',
            href: '/category',
            items: [{ id: 'child', label: '介绍', href: '/pages/intro' }],
          },
        ],
      },
    }),
  );
  const native = html.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? '';
  assert.match(native, /<summary\b/);
  for (const path of ['/archives', '/tags', '/about', '/category', '/pages/intro']) {
    assert.ok(native.includes('href="' + path + '"'), path);
  }
  assert.doesNotMatch(native, /<button\b/);
  const button = renderToStaticMarkup(React.createElement(BackToTopButton, { showAfter: 400 }));
  assert.match(button, /<button\b[^>]* disabled=""/);
  assert.match(button, /aria-hidden="true"/);
});

test('both contents panels reveal collapsed sections and focus the heading when a shell ID matches', async (t) => {
  enableJsx(t);
  const { navigateToHeading } = await import('../components/site/ReadingTools');
  const outer = { open: false };
  const inner = { open: false, parentElement: { closest: () => outer } };
  const events: string[] = [];
  const heading = {
    closest: () => inner,
    hasAttribute: () => false,
    tabIndex: 0,
    focus() {
      assert.ok(inner.open && outer.open);
      assert.equal(this.tabIndex, -1);
      events.push('focus');
    },
    scrollIntoView() {
      events.push('scroll');
    },
  };
  const page = {
    document: {
      getElementById: () => ({ matches: () => false }),
      querySelector: (selector: string) => (selector.endsWith('#reader-main') ? heading : null),
    },
    CSS: { escape: (id: string) => id },
    history: {
      replaceState(_state: unknown, _title: string, url: string) {
        events.push(url);
      },
    },
  };
  for (const [name, value] of Object.entries(page)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  assert.equal(navigateToHeading('removed'), false);
  assert.equal(navigateToHeading('reader-main'), true);
  assert.deepEqual(events, ['#reader-main', 'focus', 'scroll']);
});
