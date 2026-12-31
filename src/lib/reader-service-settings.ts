import { z } from 'zod';
import { newsletterLink, serviceOrigin, validRepository } from './reader-services';

import { umamiDomains, umamiUrl, validUmamiTag, websiteIdPattern } from './umami-config';

// Shared by the static configuration and the browser editor. The full site
// schema also validates local file paths, which requires Node.
const githubId = z.string().regex(/^[a-zA-Z0-9_=-]{0,128}$/, '请填写有效的 Giscus ID');
const fields = z.object({
  comments: z.enum(['off', 'giscus', 'utterances']).optional(),
  repository: z
    .string()
    .refine((v) => !v || validRepository(v), '请填写 GitHub owner/repository')
    .optional(),
  repoId: githubId.optional(),
  category: z.string().max(100, '讨论分类最多 100 个字符').optional(),
  categoryId: githubId.optional(),
  friendIssues: z.boolean().optional(),
  activity: z.boolean().optional(),
  communityUrl: z
    .string()
    .refine((v) => !v || serviceOrigin(v), '请填写不含路径或凭据的 HTTPS 站点地址')
    .optional(),
  newsletterUrl: z
    .string()
    .refine((v) => !v || newsletterLink(v), '请填写不含凭据或参数的 HTTPS 邮件订阅页地址')
    .optional(),
  analyticsId: z
    .string()
    .regex(/^(?:G-[A-Z0-9]{4,20})?$/, '请填写有效的 Google Analytics 衡量 ID')
    .optional(),
  umamiEnabled: z.boolean().optional(),
  umamiWebsiteId: z
    .string()
    .refine((v) => !v || websiteIdPattern.test(v), '请填写 Umami 的网站 ID（UUID）')
    .optional(),
  umamiScriptUrl: z
    .string()
    .refine((v) => !v || umamiUrl(v, true), '请填写不含参数或凭据的 HTTPS 脚本地址或站内路径')
    .optional(),
  umamiHostUrl: z
    .string()
    .refine((v) => !v || umamiUrl(v, false), '请填写不含参数或凭据的 HTTPS 接收地址或站内路径')
    .optional(),
  umamiDomains: z
    .string()
    .refine((v) => !v || umamiDomains(v), '请用英文逗号分隔域名，不含协议、端口或路径')
    .optional(),
  umamiTag: z
    .string()
    .refine((v) => !v || validUmamiTag(v), '标签限 50 个英文字母、数字、点、下划线或连字符')
    .optional(),
  umamiEvents: z.boolean().optional(),
  monitor: z.enum(['off', 'local', 'report']).optional(),
  reportPath: z
    .string()
    .regex(/^(?:\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/, '请填写同源路径，例如 /api/metrics')
    .max(180, '接收路径最多 180 个字符')
    .optional(),
});

export type ReaderServices = z.infer<typeof fields>;
// Only the authenticated form receives this marker for an invalid legacy
// destination. A normal pause must still retain all previously saved values.
export type ReaderServiceForm = ReaderServices & { umamiRepair?: 'pending' | 'edited' };

export function editReaderServiceForm(value: ReaderServiceForm, patch: ReaderServices) {
  const next = { ...value, ...patch };
  // Keep an ID-only installation open while its ID is being replaced. Editing
  // or pasting a replacement for a paused destination must never turn it on.
  if (patch.umamiWebsiteId !== undefined) next.umamiEnabled ??= !!value.umamiWebsiteId;
  if (value.umamiRepair && Object.keys(patch).some((key) => key.startsWith('umami'))) {
    next.umamiRepair = 'edited';
  }
  return next;
}

export function needsRepository(value: ReaderServices) {
  return value.comments === 'giscus' || value.comments === 'utterances' || !!value.friendIssues;
}

const discussionFields = ['repoId', 'category', 'categoryId'] as const;

export const readerServicesSchema = fields.superRefine((config, context) => {
  if (needsRepository(config) && !config.repository) {
    context.addIssue({ code: 'custom', path: ['repository'], message: '请填写 GitHub 仓库' });
  }
  if (config.comments === 'giscus') {
    for (const key of discussionFields) {
      if (!config[key]?.trim()) {
        context.addIssue({ code: 'custom', path: [key], message: '请完整填写 Giscus 配置' });
      }
    }
  }
  if (config.umamiEnabled && !config.umamiWebsiteId) {
    context.addIssue({ code: 'custom', path: ['umamiWebsiteId'], message: '请填写 Umami 网站 ID' });
  }
  if (config.monitor === 'report' && !config.reportPath) {
    context.addIssue({ code: 'custom', path: ['reportPath'], message: '请配置同源的监控接收路径' });
  }
});

// The CMS merges this patch into the stored settings. Omit incomplete edits
// to now-hidden controls without erasing previously saved values or mutating
// the form, so re-enabling the control before saving restores the user's draft.
export function readerServicePatch(value: ReaderServiceForm) {
  const { umamiRepair, ...patch } = value;
  function omitIncomplete(key: 'repository' | 'reportPath' | (typeof discussionFields)[number]) {
    if (!value[key]?.trim() || !fields.shape[key].safeParse(value[key]).success) delete patch[key];
  }
  if (!needsRepository(value)) omitIncomplete('repository');
  if (value.comments !== 'giscus') discussionFields.forEach(omitIncomplete);
  if (value.monitor !== 'report') omitIncomplete('reportPath');
  if (value.umamiEnabled === false && umamiRepair !== 'edited') {
    if (umamiRepair === 'pending') delete patch.umamiEnabled;
    for (const key of [
      'umamiWebsiteId',
      'umamiScriptUrl',
      'umamiHostUrl',
      'umamiDomains',
      'umamiTag',
      'umamiEvents',
    ] as const) {
      delete patch[key];
    }
  }
  return patch;
}
