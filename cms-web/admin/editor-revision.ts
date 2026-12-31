import type { Post } from '../api';
import { localTime } from './publication-date';
import { formatTags } from './tag-input';

export type EditorRevision = { post: Post; date: string; tags: string };

export function readRevision(initial: Post): EditorRevision {
  const changes = initial.revision?.changes;
  // The draft API allows partial documents. Missing fields inherit the saved
  // original, never transient values under the cursor before loading.
  if (!changes || typeof changes.content !== 'string' ||
      [changes.title, changes.slug, changes.publishedAt].some(value => value !== undefined && typeof value !== 'string') ||
      [changes.excerpt, changes.imageUrl, changes.categoryId, changes.series].some(value => value != null && typeof value !== 'string') ||
      (changes.tags !== undefined && (!Array.isArray(changes.tags) || changes.tags.some(tag => typeof tag !== 'string'))) ||
      (changes.publishedAt !== undefined && !Number.isFinite(Date.parse(changes.publishedAt)))) {
    throw new Error('修订草稿的字段格式有误，未替换编辑器中的内容。');
  }
  const post = {
    ...initial, ...changes,
    id: initial.id, draft: initial.draft, editVersion: initial.editVersion, revision: initial.revision,
  };
  return { post, date: localTime(post.publishedAt), tags: formatTags(post.tags) };
}

export function discardAction(loaded: EditorRevision | undefined, current: EditorRevision & { immediate: boolean }) {
  if (!loaded) return 'serverOnly';
  // Post edits are immutable, while date and tag inputs live outside the post.
  return loaded.post === current.post && loaded.tags === current.tags && loaded.date === current.date && !current.immediate
    ? 'restoreOriginal' : 'keepEdits';
}
