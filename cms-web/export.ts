import { renderMarkdown } from '@/lib/render-markdown';
import type { LoadChapter } from '@/lib/collection-export';
import type { Client, Post } from './api';
import { sanitizer } from './site';

export function loadChapter(api: Client, owner = false): LoadChapter {
  return async (selected, signal) => {
    const post = await api.get<Post>(
      owner
        ? '/api/admin/articles/' + encodeURIComponent(selected.id!)
        : '/api/public/articles/resolve?prefix=posts&key=' + encodeURIComponent(selected.slug) +
          (selected.selectionKey ? '&selectionKey=' + encodeURIComponent(selected.selectionKey) : ''),
      signal,
    );
    signal.throwIfAborted();
    const publication = Date.parse(post.publishedAt);
    const unpublished = !!post.draft || publication > Date.now();
    if (!Number.isFinite(publication) || typeof post.content !== 'string' ||
        (unpublished && (!owner || !selected.private))) {
      throw new Error('Article state changed');
    }
    return {
      readerOrigin: api.config.siteUrl,
      item: {
        id: post.id,
        slug: post.slug,
        title: post.title,
        publishedAt: post.publishedAt,
        private: unpublished,
      },
      html: sanitizer(api)(renderMarkdown(post.content).html),
    };
  };
}
