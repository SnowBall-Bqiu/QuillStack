import test from 'node:test';
import assert from 'node:assert/strict';
import {
  editReaderServiceForm,
  readerServicePatch,
  readerServicesSchema,
} from './reader-service-settings';
import { serviceConsent } from './reader-metrics';
import { cloudScript, matchesDomain, umamiDomains, umamiOptions, umamiUrl } from './umami-config';
import { umamiPage, umamiReferrer } from './umami-tracker';

const id = '5bf0ee79-3015-47a9-bf83-13644f5c9bd6';
const config = { umamiWebsiteId: id };

test('Umami Cloud can start from the website ID alone and leaves existing destinations alone', () => {
  assert.equal(serviceConsent().key, '');
  assert.equal(serviceConsent({ umamiEnabled: false, ...config }).key, '');
  const ga = { analyticsId: 'G-EXAMPLE', monitor: 'report' as const, reportPath: '/api/metrics' };
  const old = serviceConsent(ga);
  assert.equal(old.key, 'qs.permission.v1:G-EXAMPLE:/api/metrics');
  const next = serviceConsent({ ...ga, ...config });
  assert.equal(next.ga, old.ga);
  assert.equal(next.report, old.report);
  assert.notEqual(next.key, old.key);
  assert.equal(next.umami?.script, cloudScript);
  assert.equal(next.umami?.events, false);
  assert.equal(next.umami?.host, undefined);
  for (const update of [
    { umamiEvents: true },
    { umamiTag: 'public' },
    { umamiWebsiteId: id.replace('5', '7') },
    { umamiDomains: 'www.example.org' },
    { umamiHostUrl: '/stats' },
    { umamiScriptUrl: '/visit.js' },
  ])
    assert.notEqual(serviceConsent({ ...ga, ...config, ...update }).key, next.key);
  assert.equal(serviceConsent({ ...ga, ...config, umamiEnabled: false }).key, old.key);
});

test('self-hosted Umami permits only public configuration and explicit domains', () => {
  const settings = readerServicesSchema.parse({
    ...config,
    umamiScriptUrl: 'https://stat.example/a/script.js',
    umamiHostUrl: '/shared/stats/',
    umamiDomains: 'EXAMPLE.org, www.example.org, example.org',
    umamiTag: 'journal-1',
    umamiEvents: true,
    umamiApiKey: 'private',
    umamiToken: 'private',
  });
  const options = umamiOptions(settings)!;
  assert.equal(options.script, 'https://stat.example/a/script.js');
  assert.equal(options.host, '/shared/stats');
  assert.equal(options.tag, 'journal-1');
  assert.equal(options.domains, 'example.org,www.example.org');
  assert.equal(options.events, true);
  assert.ok(!JSON.stringify(settings).includes('private'));
  assert.ok(matchesDomain(options, 'WWW.EXAMPLE.ORG'));
  for (const host of ['preview.example.org', 'fakeexample.org', 'example.org.evil', 'localhost']) {
    assert.equal(matchesDomain(options, host), false);
    assert.equal(serviceConsent(settings, host).key, '');
  }
  for (const script of [
    'http://[::1]:8080/analytics',
    'http://127.0.0.1:3000/script.js',
    'http://localhost:7000/app.js',
    '/track/script.js',
  ])
    assert.equal(umamiUrl(script, true), script);
  assert.equal(umamiUrl('HTTPS://Stats.Example/Track.js', true), 'https://stats.example/Track.js');
  assert.equal(umamiUrl('/stats/a%20b.js', true), '/stats/a%20b.js');
  assert.equal(umamiDomains('\uFEFFExample.org, [::1]'), 'example.org,[::1]');
});

test('invalid Umami addresses, IDs, switches and domains are rejected before tracking', () => {
  for (const value of [
    'http://stats.example.org/script.js',
    '//stats.example.org/file',
    'javascript:alert(1)',
    'https://u:p@stats.example.org/script.js',
    'https://@stats.example.org/f',
    'https:///invalid',
    'https://example.org/a?token=test',
    '/script#id',
    '/a/../script.js',
    '/%2e%2e/a',
    '/stats/%2E.%2Fscript.js',
    '/stats%5C..%5cscript.js',
    '/%2Fexternal.example',
    '/stats/\uFEFFjs',
    '/stats/\u0085js',
    '/assets\\track.js',
    '/ bad',
    'http://localhost.example.org/script.js',
    'data:text/javascript,x',
  ]) {
    for (const key of ['umamiScriptUrl', 'umamiHostUrl']) {
      const bad = { ...config, [key]: value };
      assert.equal(readerServicesSchema.safeParse(bad).success, false, value);
      assert.equal(umamiOptions(bad), undefined, value);
    }
  }
  for (const patch of [
    { umamiWebsiteId: 'sample' },
    { umamiEnabled: true, umamiWebsiteId: '' },
    { umamiScriptUrl: 'https://stats.example.org/' },
    { umamiDomains: 'https://host' },
    { umamiDomains: ',site.org' },
    { umamiDomains: 'site.org:8080' },
    { umamiDomains: '*.site.org' },
    { umamiDomains: '\u212A.example.org' },
    { umamiDomains: '\u0085example.org' },
    { umamiTag: 'a b' },
    { umamiTag: 'a'.repeat(51) },
    { umamiEnabled: 'true' },
    { umamiEvents: 1 },
  ])
    assert.equal(readerServicesSchema.safeParse({ ...config, ...patch }).success, false);
});

test('malformed analytics fields in an external CMS response cannot break the reader', () => {
  for (const patch of [
    { umamiWebsiteId: [id] },
    { umamiEnabled: 'false' },
    { umamiEvents: 1 },
    { umamiDomains: ['example.com'] },
    { umamiScriptUrl: false },
    { umamiHostUrl: {} },
    { umamiTag: null },
  ]) {
    const stored = { ...config, analyticsId: 'G-EXAMPLE', ...patch };
    const service = serviceConsent(stored as unknown as Parameters<typeof serviceConsent>[0]);
    assert.equal(service.umami, undefined);
    assert.equal(service.ga, 'G-EXAMPLE');
  }
});

test('closing Umami discards broken hidden edits while preserving saved identifiers', () => {
  const initial = { ...config, umamiEnabled: true, umamiScriptUrl: '/umami.js' };
  const patch = readerServicePatch({
    ...initial,
    umamiEnabled: false,
    umamiWebsiteId: 'draft',
    umamiScriptUrl: 'invalid',
    umamiTag: ' ',
    umamiDomains: 'invalid/',
    umamiEvents: true,
    umamiHostUrl: 'user:pass',
    analyticsId: 'G-EXAMPLE',
  });
  assert.deepEqual(patch, { umamiEnabled: false, analyticsId: 'G-EXAMPLE' });
  assert.equal(readerServicesSchema.parse({ ...initial, ...patch }).umamiWebsiteId, id);
});

test('an invalid legacy destination can be repaired while paused without storing editor state', () => {
  const pending = Object.freeze({
    ...config,
    umamiEnabled: false,
    umamiRepair: 'pending' as const,
    umamiScriptUrl: '',
    umamiDomains: 'example.org',
    umamiEvents: true,
    analyticsId: 'G-EXAMPLE',
  });
  const untouched = editReaderServiceForm(pending, { activity: true });
  assert.deepEqual(readerServicePatch(untouched), { analyticsId: 'G-EXAMPLE', activity: true });
  const patch = readerServicePatch(
    editReaderServiceForm(pending, {
      umamiScriptUrl: '/stats/script.js',
      umamiHostUrl: '/stats/',
    }),
  );
  assert.equal('umamiRepair' in patch, false);
  assert.equal(umamiOptions(readerServicesSchema.parse(patch)), undefined);
  const running = umamiOptions({ ...patch, umamiEnabled: true })!;
  assert.equal(running.website, id);
  assert.equal(running.script, '/stats/script.js');
  assert.equal(running.host, '/stats');
  assert.equal(running.domains, 'example.org');
  assert.equal(running.events, true);
  assert.equal(umamiOptions(pending), undefined);
  assert.equal(editReaderServiceForm(config, { umamiWebsiteId: '' }).umamiEnabled, true);
  assert.equal(editReaderServiceForm(pending, { umamiWebsiteId: id }).umamiEnabled, false);
});

test('Umami records public paths without collecting the URL query, fragment or account pages', () => {
  const url = (s: string) => new URL(s, 'https://reader.example');
  for (const path of [
    '/account',
    '/account#confirm=test',
    '/admin/',
    '/api/admin/metrics',
    '/newsletter',
    'file:///posts/x',
    'https://user:pass@reader.example/',
  ])
    assert.equal(umamiPage(url(path)), undefined);
  assert.deepEqual(umamiPage(url('/posts/demo?token=private#part')), {
    hostname: 'reader.example',
    title: 'posts',
    url: '/posts/demo',
  });
  assert.deepEqual(umamiPage(url('/search?q=private')), {
    hostname: 'reader.example',
    title: 'search',
    url: '/search',
  });
});

test('Umami referrers retain only a public internal route or an external origin', () => {
  const clean = (from: string) => umamiReferrer(from, 'https://reader.example');
  assert.equal(clean('https://reader.example/account#confirm=private'), '');
  assert.equal(clean('https://reader.example/posts/intro?secret=yes#demo'), '/posts/intro');
  assert.equal(clean('https://search.example/result?q=private'), 'https://search.example/');
  assert.equal(clean('https://user:secret@site.example/path'), '');
  assert.equal(clean('data:text/plain,example'), '');
  assert.equal(clean('unexpected'), '');
});
