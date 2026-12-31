import assert from 'node:assert/strict';
import test from 'node:test';
import { readerServicesSchema } from './types';
import {
  friendIssueUrl,
  githubComments,
  serviceOrigin,
  visitorId,
  newsletterLink,
} from './reader-services';

test('reader service options are opt-in, bounded and public-only', () => {
  assert.equal(githubComments({}, 'article', 'one', false, true), undefined);
  assert.deepEqual(readerServicesSchema.parse({ token: 'private', privateUrl: 'secret' }), {});
  assert.equal(
    readerServicesSchema.safeParse({ comments: 'giscus', repository: 'org/repo' }).success,
    false,
  );
  assert.equal(
    readerServicesSchema.safeParse({ friendIssues: true, repository: 'org/..' }).success,
    false,
  );
  for (const bad of [
    'http://example.org',
    '//host/path',
    'https://name:secret@example.org',
    'https://site.org/path',
    'https://site.org?token=key',
  ]) {
    assert.equal(serviceOrigin(bad), undefined);
  }
  assert.equal(serviceOrigin('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000');
  assert.equal(
    readerServicesSchema.safeParse({ monitor: 'report', reportPath: '//elsewhere' }).success,
    false,
  );
});
test('GitHub comments keep a stable identity and disjoint article and page discussions', () => {
  const options = readerServicesSchema.parse({
    repository: 'org/site',
    comments: 'giscus',
    repoId: 'key',
    category: 'News',
    categoryId: 'id',
    friendIssues: true,
  });
  assert.match(friendIssueUrl(options)!, /org\/site\/issues\/new\?template=friend-link.yml$/);
  const main = githubComments(options, 'article', '123', false, false)!;
  const page = githubComments(options, 'page', '123', true, true)!;
  assert.notEqual(main.attributes['data-term'], page.attributes['data-term']);
  assert.equal(page.attributes['data-theme'], 'dark');
  const issues = githubComments(
    { ...options, comments: 'utterances' },
    'article',
    '123',
    true,
    false,
  )!;
  assert.equal(issues.origin, 'https://utteranc.es');
  assert.equal(issues.attributes['issue-term'], main.attributes['data-term']);
});

test('visitors retain their identity per origin if browser storage is unavailable', () => {
  const first = visitorId('https://example.org');
  assert.match(first, /^[a-f0-9]{32}$/);
  assert.equal(visitorId('https://example.org'), first);
  assert.notEqual(visitorId('https://other.example.org'), first);
});

test('subscription links are public pages and do not carry credentials or confirmation tokens', () => {
  for (const value of [
    'http://blog.example.org/account',
    'https://name:secret@site.org',
    'https://example.org/account?confirm=private',
    'https://example.org/account#secret',
    '//site.org',
    'https:///account',
  ]) {
    assert.equal(newsletterLink(value), undefined);
    assert.equal(readerServicesSchema.safeParse({ newsletterUrl: value }).success, false);
  }
  assert.equal(
    newsletterLink('https://blog.example.org/account'),
    'https://blog.example.org/account',
  );
  assert.equal(newsletterLink('http://127.0.0.1:9100/account'), 'http://127.0.0.1:9100/account');
});
