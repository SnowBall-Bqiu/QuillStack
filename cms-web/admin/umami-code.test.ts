import test from 'node:test';
import assert from 'node:assert/strict';
import { readUmamiCode } from './umami-code';
import {
  editReaderServiceForm,
  readerServicePatch,
  readerServicesSchema,
} from '@/lib/reader-service-settings';
import { cloudScript, umamiOptions } from '@/lib/umami-config';

const id = '5bf0ee79-3015-47a9-bf83-13644f5c9bd6';

test('the Umami tracking code importer only extracts documented public fields', () => {
  const parsed = readUmamiCode(
    '<script defer data-website-id="' +
      id +
      '"\n src="https://stats.example/script.js" data-host-url="/analytics/" ' +
      " data-domains='site.org, www.site.org' data-tag='blog' data-distinct-id='private' data-errors='true'></script>",
  );
  assert.deepEqual(parsed, {
    umamiWebsiteId: id,
    umamiScriptUrl: 'https://stats.example/script.js',
    umamiHostUrl: '/analytics/',
    umamiDomains: 'site.org, www.site.org',
    umamiTag: 'blog',
  });
  assert.equal(
    readUmamiCode('<script async src="/proxy.js" data-website-id="' + id + '"></script>')
      ?.umamiHostUrl,
    '',
  );
});

test('invalid, ambiguous or executable tracking snippets never become settings', () => {
  const good = '<script defer data-website-id="' + id + '" src="/stats/script.js"></script>';
  for (const bad of [
    good + good,
    good.replace('defer', 'onload="bad()"'),
    good.replace('defer', 'src="/second.js"'),
    good.replace('></script>', '>run()</script>'),
    good.replace('/stats/script.js', 'javascript:bad'),
    good.replace(id, 'not-an-id'),
    '<img src="/stats">' + good,
    good.replace('defer', 'data-host-url="//bad"'),
    good.replace('defer', 'src=/extra.js'),
    good.replace('defer', 'onload=alert(1)'),
    good.replace('defer', 'data-host-url=/%2Fexternal.example'),
    good.replace('defer', 'data-host-url=/stats/%2e%2e%2fother'),
    good.replace('defer', 'data-tag=one=two'),
    good.replace('defer', 'data-tag=oops"'),
    good.replace('defer', 'data-tag='),
  ]) {
    assert.equal(readUmamiCode(bad), undefined);
  }
});

test('valid unquoted tracker values work and pasting Cloud clears old proxy settings', () => {
  const proxy = readUmamiCode(
    '<script async src=/stats/script.js data-website-id=' +
      id +
      ' data-host-url=/stats/ data-domains=example.org data-tag=stage-1></script>',
  );
  assert.deepEqual(proxy, {
    umamiWebsiteId: id,
    umamiScriptUrl: '/stats/script.js',
    umamiHostUrl: '/stats/',
    umamiDomains: 'example.org',
    umamiTag: 'stage-1',
  });
  const cloud = readUmamiCode(
    '<SCRIPT defer SRC=HTTPS://cloud.umami.is/script.js DATA-WEBSITE-ID=' + id + '></SCRIPT>',
  );
  assert.ok(cloud);
  const repaired = editReaderServiceForm(
    { ...proxy, umamiRepair: 'pending', umamiEnabled: false },
    cloud,
  );
  assert.equal(repaired.umamiRepair, 'edited');
  const paused = readerServicePatch(repaired);
  assert.equal(paused.umamiEnabled, false);
  assert.equal(paused.umamiHostUrl, '');
  assert.equal(paused.umamiDomains, 'example.org');
  assert.equal(umamiOptions(paused), undefined);
  const saved = readerServicesSchema.parse(
    readerServicePatch({
      ...proxy,
      ...cloud,
      umamiEnabled: true,
      umamiEvents: true,
      analyticsId: 'G-EXAMPLE',
    }),
  );
  assert.equal(saved.analyticsId, 'G-EXAMPLE');
  assert.deepEqual(umamiOptions(saved), {
    website: id,
    script: cloudScript,
    host: undefined,
    domains: 'example.org',
    tag: undefined,
    events: true,
  });
});

test('a pasted script only replaces a domain limit when data-domains is present', () => {
  const original = { umamiWebsiteId: id, umamiDomains: 'example.org' };
  for (const [attribute, expected] of [
    ['', 'example.org'],
    ['data-domains="new.example.org"', 'new.example.org'],
    ['data-domains=""', undefined],
  ] as const) {
    const fragment = readUmamiCode(
      '<script src="/metrics.js" data-website-id="' + id + '" ' + attribute + '></script>',
    );
    assert.ok(fragment);
    const next = editReaderServiceForm(original, fragment);
    const options = umamiOptions(readerServicePatch(next));
    assert.ok(options);
    assert.equal(options.domains, expected);
    assert.equal(original.umamiDomains, 'example.org');
  }
});
