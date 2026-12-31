import type { SiteSettings } from '@/lib/types';
import { RequestError, type Client } from '../api';
import { readInstallation } from '../community/session';

export async function ownerSettings(api: Client, signal: AbortSignal): Promise<SiteSettings | undefined> {
  try {
    const data = await api.get<SiteSettings>('/api/admin/settings', signal);
    if (typeof data?.siteTitle !== 'string') {
      throw new Error('未读到有效的站点设置，请检查 CMS API 版本后重试。');
    }
    return data;
  } catch (error) {
    if (!(error instanceof RequestError) || error.status !== 404) throw error;
    // A missing admin route at the proxy does not imply an empty database.
    // Older APIs lack this check but return a dedicated missing-file message.
    const setup = await readInstallation(api, signal);
    if (setup?.initialized === false || (setup?.initialized === undefined && error.message === '未找到内容')) return;
    throw new Error('无法确认站点是否已初始化。请检查 /api/admin/settings 的转发规则和 CMS API 版本后重试。');
  }
}
