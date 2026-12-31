'use client';

import { useEffect, useRef, useState } from 'react';
import { Eye, Heart, MessageSquare } from 'lucide-react';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { count, publicActivity, type Activity } from '@/lib/activity';
import { serviceOrigin, visitorId } from '@/lib/reader-services';
import { useReaderLanguage } from './ReaderLanguage';
import ReaderLoading from './ReaderLoading';

export function HomeActivity({
  endpoint,
  snapshot,
  cms = false,
}: {
  endpoint?: string;
  snapshot?: Activity;
  cms?: boolean;
}) {
  const [received, setData] = useState<{ endpoint: string; data: Activity }>();
  const data = endpoint && received?.endpoint === endpoint ? received.data : snapshot;
  const { english } = useReaderLanguage();
  useEffect(() => {
    if (!endpoint) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    let active = true;
    fetch(endpoint, {
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((result) => {
        if (active) setData({ endpoint, data: publicActivity(result) });
      })
      .catch(() => {
        if (active) setData({ endpoint, data: { popular: [], recent: [] } });
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [endpoint]);

  if (!data) return endpoint ? <ReaderLoading compact /> : null;
  const origin = endpoint && !cms ? serviceOrigin(new URL(endpoint).origin) : '';
  return (
    <>
      {data.popular.length > 0 && (
        <section>
          <h2 className="mb-3 font-headline text-lg font-bold">
            {english ? 'Popular posts' : '热门文章'}
          </h2>
          <ol className="divide-y">
            {data.popular.map((post, i) => (
              <li key={post.slug} className="flex gap-3 py-3 text-sm">
                <span className="font-mono text-muted-foreground">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <div className="min-w-0">
                  <a
                    className="hover:underline [overflow-wrap:anywhere]"
                    href={buildCanonicalArticlePath(post.slug)}
                  >
                    {post.title}
                  </a>
                  <div className="mt-1 flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
                    {post.views > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Eye size={13} />
                        {post.views}
                        <span className="sr-only">{english ? ' views' : ' 次阅读'}</span>
                      </span>
                    )}
                    {post.likes > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Heart size={13} />
                        {post.likes}
                        <span className="sr-only">{english ? ' likes' : ' 个赞'}</span>
                      </span>
                    )}
                    {post.comments > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare size={13} />
                        {post.comments}
                        <span className="sr-only">{english ? ' comments' : ' 条评论'}</span>
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
      {data.recent.length > 0 && (
        <section>
          <h2 className="mb-3 font-headline text-lg font-bold">
            {english ? 'Latest comments' : '最新评论'}
          </h2>
          <ul className="divide-y">
            {data.recent.map((comment) => (
              <li key={comment.id} className="py-3 text-sm [overflow-wrap:anywhere]">
                <a
                  href={
                    (origin || '') +
                    buildCanonicalArticlePath(comment.slug) +
                    (cms || origin ? '#comment-' + comment.id : '#qs-comments')
                  }
                  className="block hover:underline"
                >
                  <span className="line-clamp-2">
                    <strong>{comment.author}</strong> · {comment.body}
                  </span>
                  <span className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                    {comment.title}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

type Metrics = {
  views: number;
  likes: number;
  liked: boolean;
  likesEnabled: boolean;
  statsEnabled: boolean;
  requireLogin: boolean;
};

export function MetricLabels({ data }: { data: Metrics }) {
  const { english } = useReaderLanguage();
  return (
    <>
      {data.statsEnabled && (
        <span className="inline-flex items-center gap-1">
          <Eye size={15} />
          {count(data.views)} {english ? (count(data.views) === 1 ? 'view' : 'views') : '次阅读'}
        </span>
      )}
      {data.likesEnabled && (
        <span className="inline-flex items-center gap-1">
          <Heart size={15} fill={data.liked ? 'currentColor' : 'none'} />
          {count(data.likes)} {english ? (count(data.likes) === 1 ? 'like' : 'likes') : '个赞'}
        </span>
      )}
    </>
  );
}

// Static exports may opt into the CMS's anonymous interaction API. Never send
// owner credentials or bypass member-only or verification requirements.
type MetricsTarget = {
  origin: string;
  kind: 'article' | 'page';
  id: string;
  slug: string;
};

export function StaticMetrics(props: MetricsTarget) {
  const base = serviceOrigin(props.origin);
  if (!base) return null;
  return <MetricsPanel key={JSON.stringify([base, props.kind, props.id])} {...props} origin={base} />;
}

function MetricsPanel({ origin: base, kind, id, slug }: MetricsTarget) {
  const { english } = useReaderLanguage();
  const [data, set] = useState<Metrics | null>();
  const [saving, save] = useState(false);
  const [failed, fail] = useState(false);
  const visitor = useRef('');
  const visited = useRef('');
  const path =
    kind === 'page' ? '/pages/' + encodeURIComponent(slug) : buildCanonicalArticlePath(slug);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 8000);
    visitor.current ||= visitorId(base);
    const target = { id, kind, visitorId: visitor.current };
    const key = base + '/' + kind + '/' + id;
    const opts = {
      signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    } as const;
    fetch(base + '/api/community/thread?' + new URLSearchParams({ ...target, pageSize: '1' }), opts)
      .then(async (response) => {
        if (!response.ok || signal.aborted) return;
        const thread: Metrics = await response.json();
        if (signal.aborted || !thread) return;
        set(thread);
        if (thread.statsEnabled && visited.current !== key) {
          visited.current = key;
          const result = await fetch(base + '/api/community/view', {
            ...opts,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(target),
          });
          if (result.ok && !signal.aborted) {
            const views = count((await result.json()).views);
            if (!signal.aborted)
              set((old) => old && { ...old, views: Math.max(count(old.views), views) });
          }
        }
      })
      .catch(() => {
        /* Optional service failures do not block the article. */
      })
      .finally(() => {
        clearTimeout(timer);
        if (active) set((previous) => previous ?? null);
      });
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, kind, id]);

  if (data === null) return null;
  if (!data) return <span className="qs-metrics-placeholder" aria-hidden />;
  async function like() {
    if (saving || !data) return;
    save(true);
    try {
      const response = await fetch(base + '/api/community/like', {
        signal: AbortSignal.timeout(10000),
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, id, visitorId: visitor.current, liked: !data.liked }),
      });
      if (!response.ok) throw new Error('Like unavailable');
      const result = await response.json();
      set((old) => old && { ...old, liked: result.liked === true, likes: count(result.likes) });
    } catch {
      fail(true);
    } finally {
      save(false);
    }
  }
  return (
    <>
      <MetricLabels data={data} />
      {data.likesEnabled &&
        (data.requireLogin || failed ? (
          <a href={base + path + '#qs-discussion'} rel="noreferrer" className="underline">
            {english ? 'Continue on the community site' : '前往互动站点点赞'}
          </a>
        ) : (
          <button
            className="py-2 underline underline-offset-4"
            type="button"
            aria-pressed={data.liked}
            onClick={like}
            disabled={saving}
          >
            {data.liked ? (english ? 'Unlike' : '取消点赞') : english ? 'Like' : '点赞'}
          </button>
        ))}
    </>
  );
}
