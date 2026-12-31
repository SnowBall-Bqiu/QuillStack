'use client';

import { ReaderProblem } from '@/components/site/ReaderProblem';

export default function ErrorView({ reset }: { reset: () => void }) {
  return <ReaderProblem retry={reset} />;
}
