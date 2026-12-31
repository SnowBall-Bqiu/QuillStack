import { version } from 'react';

// React 18 forwards this HTML attribute in lowercase. React 19 knows its JSX name.
export const highImagePriority = version.startsWith('18.')
  ? { fetchpriority: 'high' } as const
  : { fetchPriority: 'high' } as const;
