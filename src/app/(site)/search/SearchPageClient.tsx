'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { isSearchIndex, needsFuzzySearch, searchMode, searchArticles, tagCounts, type ReaderArticle } from '@/lib/reader';
import type { SiteSettings } from '@/lib/types';
import SearchView from '@/components/site/SearchView';

export default function SearchPageClient({ settings }: { settings: SiteSettings }) {
  const params = useSearchParams();
  const router = useRouter();
  const query = Array.from(params.get('q')?.trim() ?? '').slice(0,200).join('');
  const sort = params.get('sort') === 'date' ? 'date' : 'relevance';
  const [articles, setArticles] = useState<ReaderArticle[]>();
  const [indexFailure, setIndexFailure] = useState<string>();
  const [matcherFailure, setMatcherFailure] = useState<string>();
  const failed = !!query && indexFailure === query;
  const mode = searchMode(params.get('match'));
  const loading = !!query && !articles && !failed;
  const [matcher, setMatcher] = useState<typeof import('@/lib/fuzzy-search')>();

  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    fetch('/search-index.json', { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Search index unavailable');
        const data = await response.json();
        if (!isSearchIndex(data)) throw new Error('Invalid search index');
        if (active) {
          setIndexFailure(undefined);
          setArticles(data);
        }
      })
      .catch(() => { if (active) setIndexFailure(query); })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [loading, query]);

  const exact = useMemo(() => searchArticles(articles ?? [], query, sort)
    .map(({ article, snippet }) => ({ ...article, snippet })), [articles, query, sort]);
  const approximate = !!articles && needsFuzzySearch(query, mode, exact.length);
  const approximateFailed = approximate && !matcher && matcherFailure === query;
  const pending = loading || (approximate && !matcher && !approximateFailed);
  useEffect(() => {
    if (!approximate || matcher || approximateFailed) return;
    let active = true;
    import('@/lib/fuzzy-search').then(module => { if (active) setMatcher(module); })
      .catch(() => { if (active) setMatcherFailure(query); });
    return () => { active = false; };
  }, [approximate, matcher, approximateFailed, query]);
  const matches = useMemo(() => approximate && articles && matcher
    ? matcher.searchWithTypos(articles, query, sort) : exact, [approximate, articles, matcher, query, sort, exact]);
  const popularTags = useMemo(() => query && articles && !matches.length
    ? tagCounts(articles).slice(0, 8).map(([tag]) => tag) : [], [articles, matches.length, query]);

  const pageSize = settings.pagination.postsPerPage;
  const raw = params.get('page') ?? '';
  const requested = /^\d+$/.test(raw) && Number(raw)<=4294967295 ? Number(raw) : 1;
  const current = Number.isSafeInteger(requested) && requested > 1
    ? Math.min(requested, Math.max(1, Math.ceil(matches.length / pageSize))) : 1;
  useEffect(() => {
    if (pending || failed || approximateFailed || !params.has('page') ||
        current > 1 && raw === String(current) && params.getAll('page').length === 1) return;
    const next = new URLSearchParams(params);
    if (current === 1) next.delete('page');
    else next.set('page', String(current));
    router.replace('/search' + (next.size ? '?' + next : '') + location.hash, {scroll:false});
  }, [current, pending, failed, approximateFailed, raw, params, router]);
  return (
    <SearchView settings={settings} mode={mode} approximate={approximate} query={query} sort={sort}
      articles={matches.slice((current - 1) * pageSize, current * pageSize)}
      pageSize={pageSize} current={current} total={matches.length}
      popularTags={popularTags} pending={pending} failed={failed} approximateFailed={approximateFailed}
      onRetry={() => approximateFailed ? location.reload() : setIndexFailure(undefined)}
      onSearch={url => { setIndexFailure(undefined); setMatcherFailure(undefined); router.push(url); }} linkComponent={Link} />
  );
}
