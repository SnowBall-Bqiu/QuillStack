import { format, formatISO } from 'date-fns';
import type { Post } from '../api';

type DocumentDate = Pick<Post, 'id' | 'publishedAt' | 'draft'>;

export function localTime(date: string) {
  const d = new Date(date);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function defaultImmediate(post: DocumentDate, page: boolean, now = Date.now()) {
  return !page && (!post.id || post.draft === true) && Date.parse(post.publishedAt) <= now;
}

// The API stores only publishedAt. Remember a deliberate backdate or withdrawn
// article in this browser, but ignore the preference after a remote date change.
function key(site: string, id: string) {
  return 'qs.fixed-date:' + site + ':' + id;
}

export function openImmediate(post: DocumentDate, page: boolean, site: string) {
  if (!defaultImmediate(post, page)) return false;
  if (!post.id) return true;
  try { return localStorage.getItem(key(site, post.id)) !== post.publishedAt; }
  catch { return true; }
}

export function rememberDate(post: DocumentDate, immediate: boolean, site: string) {
  if (!post.id) return;
  try {
    if (post.draft && !immediate) localStorage.setItem(key(site, post.id), post.publishedAt);
    else localStorage.removeItem(key(site, post.id));
  } catch { /* A blocked local preference must never turn a successful save into an error. */ }
}

export function publicationDate(
  post: DocumentDate, date: string, immediate: boolean, draft: boolean, now = new Date(),
) {
  // A datetime-local control contains only the displayed minute. Using that
  // value for a new release can put it before a subscription confirmed earlier
  // in the same minute. Keep both milliseconds and the writer's local offset.
  if (immediate && !draft && (!post.id || post.draft)) {
    return format(now, "yyyy-MM-dd'T'HH:mm:ss.SSSXXX");
  }
  if (post.id && date === localTime(post.publishedAt)) return post.publishedAt;
  return formatISO(new Date(date));
}
