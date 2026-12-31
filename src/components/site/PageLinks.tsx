'use client';

import type { ElementType } from 'react';
import { useReaderLanguage } from './ReaderLanguage';
import {
  Pagination, PaginationContent, PaginationItem, PaginationLink,
  PaginationPrevious, PaginationNext, PaginationEllipsis,
} from '@/components/ui/pagination';

type Props = {
  current: number;
  previous?: string;
  next?: string;
  pages: Array<{ page: number | '…'; url?: string }>;
  linkComponent?: ElementType;
};

export default function PageLinks({ current, previous, next, pages, linkComponent }: Props) {
  const { english } = useReaderLanguage();
  const disabled = {
    'aria-disabled': true,
    role: 'link',
    tabIndex: -1,
    className: 'pointer-events-none opacity-50',
    linkComponent: 'span',
  } as const;
  return (
    <div className="mt-12 flex justify-center max-w-4xl">
      <Pagination aria-label={english ? "Pagination" : "分页导航"}>
        <PaginationContent className="flex-wrap justify-center">
          <PaginationItem>
            <PaginationPrevious children={english ? 'Previous' : '上一页'} aria-label={english ? "Previous page" : "上一页"} {...(!previous ? disabled : {
              href: previous, rel: 'prev', linkComponent,
            })} />
          </PaginationItem>
          {pages.map(({page, url}, index) => (
            <PaginationItem key={page === '…' ? 'gap-' + index : page}>
              {page === '…' ? <PaginationEllipsis /> : (
                <PaginationLink linkComponent={linkComponent} href={url}
                  aria-label={english ? 'Page ' + page : '第 ' + page + ' 页'} isActive={current === page}>
                  {page}
                </PaginationLink>
              )}
            </PaginationItem>
          ))}
          <PaginationItem>
            <PaginationNext children={english ? 'Next' : '下一页'} aria-label={english ? "Next page" : "下一页"} {...(!next ? disabled : {
              href: next, rel: 'next', linkComponent,
            })} />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
