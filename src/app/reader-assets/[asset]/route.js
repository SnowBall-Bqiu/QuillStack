// Registered only in server mode. See pageExtensions in next.config.ts.
import { readerAsset } from '@/lib/reader-assets';

// These routes can contain full text. Check publication status before reuse.
export const dynamic = 'force-dynamic';

export async function GET(_request, { params }) {
  return readerAsset((await params).asset);
}
