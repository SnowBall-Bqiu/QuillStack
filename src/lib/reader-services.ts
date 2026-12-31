import type { ReaderServices } from './types';

export const githubRepository = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
export function validRepository(value: string) {
  return githubRepository.test(value) && !/\/\.{1,2}$/.test(value);
}

export function serviceOrigin(value: string) {
  try {
    const url = new URL(value);
    if (
      !/^https?:\/\/[^/?#\\\s]+\/?$/.test(value) ||
      url.username ||
      url.password ||
      url.pathname !== '/'
    )
      return;
    if (url.protocol !== 'https:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
      return;
    return url.origin;
  } catch {
    return;
  }
}

export function newsletterLink(value?: string) {
  if (!value || value.length > 2048 || !/^https?:\/\/[^/\s?#\\]+(?:\/[^\s?#\\]*)?$/.test(value))
    return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && serviceOrigin(url.origin)) return url.href;
  } catch {
    /* A broken subscription link must not disable the footer. */
  }
}

// Use the immutable content ID, including on legacy URLs and after slug changes.
export function githubComments(
  config: ReaderServices,
  kind: 'article' | 'page',
  id: string,
  dark: boolean,
  en: boolean,
) {
  const repo = config.repository || '';
  if (!validRepository(repo)) return;
  const term = 'QuillStack ' + kind + '/' + id;
  if (config.comments === 'giscus' && config.repoId && config.category && config.categoryId) {
    return {
      name: 'Giscus',
      origin: 'https://giscus.app',
      help: 'https://github.com/' + repo + '/discussions',
      attributes: {
        'data-repo': repo,
        'data-repo-id': config.repoId,
        'data-category': config.category,
        'data-category-id': config.categoryId,
        'data-mapping': 'specific',
        'data-term': term,
        'data-strict': '1',
        'data-reactions-enabled': '1',
        'data-emit-metadata': '0',
        'data-input-position': 'bottom',
        'data-theme': dark ? 'dark' : 'light',
        'data-lang': en ? 'en' : 'zh-CN',
      } as Record<string, string>,
    };
  }
  if (config.comments === 'utterances')
    return {
      name: 'Utterances',
      origin: 'https://utteranc.es',
      help: 'https://github.com/' + repo + '/issues',
      attributes: {
        repo,
        'issue-term': term,
        theme: dark ? 'github-dark' : 'github-light',
      } as Record<string, string>,
    };
}

export function friendIssueUrl(config?: ReaderServices) {
  if (config?.friendIssues && config.repository && validRepository(config.repository)) {
    return 'https://github.com/' + config.repository + '/issues/new?template=friend-link.yml';
  }
}

const sessionVisitors = new Map<string, string>();

export function visitorId(origin: string) {
  const key = 'qs-visitor:' + origin;
  const value = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  try {
    const saved = localStorage.getItem(key);
    if (saved && /^[0-9a-f]{32}$/.test(saved)) return saved;
    localStorage.setItem(key, value);
  } catch {
    // Do not count every view or like as a new visitor when storage is blocked.
    const previous = sessionVisitors.get(key);
    if (previous) return previous;
    sessionVisitors.set(key, value);
  }
  return value;
}
