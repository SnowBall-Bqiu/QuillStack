import { readerIdentity } from './reader-locale';
import { truncateDescription } from './seo';
import { loadSiteSettingsSync } from './content-config';
import type { SiteSettings } from './types';

// 同步读取配置（用于构建时的静态元数据）
function loadSettingsSync(): SiteSettings {
  return loadSiteSettingsSync();
}

export function getSettingsSync(): SiteSettings {
  return loadSettingsSync();
}

// 获取站点元数据配置
export function getSiteMetadata() {
  const settings = getSettingsSync();
  
  const identity = readerIdentity(settings);
  return {
    title: identity.title ?? '我的博客',
    titleTemplate: `%s | ${settings?.header?.title ?? '博客'}`,
    description: truncateDescription(identity.description ?? '个人博客站点'),
    keywords: settings?.seo?.keywords ?? ['博客', '技术', '开发'],
    author: identity.author ?? '博主',
    siteUrl: settings?.seo?.siteUrl ?? 'https://example.com',
    twitterHandle: settings?.seo?.twitterHandle,
  };
}

// 获取主题配置
export function getThemeConfig() {
  const settings = getSettingsSync();
  
  return {
    bodyFont: settings?.theme?.bodyFont ?? 'PT Sans',
    headlineFont: settings?.theme?.headlineFont ?? 'Space Grotesk',
  };
}
