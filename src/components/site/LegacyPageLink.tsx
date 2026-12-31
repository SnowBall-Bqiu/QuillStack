'use client';

import { useEffect, useState, type ComponentPropsWithoutRef } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { listPageHref } from './PaginationControls';

function extraQuery(search: string) {
  const rest = new URLSearchParams(search);
  rest.delete('page');
  return rest.size ? '?' + rest : '';
}

// Keep HTML anchors crawlable at build time. Carry through other query
// parameters on navigation once the browser location is available.
export function StaticPageLink({ href, ...props }: ComponentPropsWithoutRef<'a'> & { href: string }) {
  const [query, setQuery] = useState('');
  useEffect(() => { setQuery(extraQuery(location.search)); }, [href]);
  return <Link {...props} href={href + query} />;
}

export default function LegacyPageLink({ base, count }: { base: string; count: number }) {
  const query = useSearchParams();
  const router = useRouter();
  useEffect(() => {
    if (!query.has('page')) return;
    const raw = query.get('page') ?? '';
    const requested = /^\d+$/.test(raw) ? Number(raw) : 1;
    const page = Number.isSafeInteger(requested) && requested > 0 && requested <= count ? requested : 1;
    router.replace(listPageHref(base, page) + extraQuery(query.toString()) + location.hash);
  }, [base, count, query, router]);
  return null;
}
