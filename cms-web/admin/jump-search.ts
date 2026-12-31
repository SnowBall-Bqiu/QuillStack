import { Blocks, ContactRound, Files, FileText, FolderSync, Images, MessagesSquare, Settings2, SlidersHorizontal, Tags } from 'lucide-react';
import { interactionJumps } from './interaction-jumps';
import { cacheJumps, friendJumps, mediaJumps } from './manage-jumps';
import { siteJumps, transferJumps } from './site-jumps';

export const sections = [
  { page: 'articles', label: '文章管理', icon: Files, keywords: '博客 草稿 发布' },
  { page: 'settings', label: '站点设置', icon: Settings2, keywords: '配置 导航 菜单 作者 页脚', fields: siteJumps },
  { page: 'transfer', label: '站点迁移', icon: FolderSync, keywords: '导入 导出 静态', fields: transferJumps },
  { page: 'interaction', label: '互动管理', icon: MessagesSquare, keywords: '评论 点赞 审核 读者 注册 验证 统计', fields: interactionJumps },
  { page: 'pages', label: '独立页面', icon: FileText, keywords: '关于' },
  { page: 'media', label: '媒体库', icon: Images, keywords: '图片 文件 上传' },
  { page: 'taxonomy', label: '分类与标签', icon: Tags },
  { page: 'friends', label: '友情链接', icon: ContactRound, keywords: '友链', fields: friendJumps },
  { page: 'preferences', label: '首选项', icon: SlidersHorizontal, keywords: '系统偏好', fields: [
    ...mediaJumps, ...cacheJumps,
    { field: 'newsletter', label: '邮件订阅', keywords: '邮件 订阅 通知 邮箱', group: '邮件订阅' },
    { field: 'mail', label: '发件设置', keywords: '邮件发件设置 SMTP 发件邮箱 宝塔 宝塔邮局 宝塔发件API 邮件服务 密码 授权码 端口 STARTTLS', group: '首选项' },
    { field: 'mailTest', label: '发送测试邮件', keywords: '试发 收件邮箱 邮件测试', group: '发件设置' },
  ] },
  { page: 'plugins', label: '插件管理', icon: Blocks },
];

export const groups = [
  { label: '内容', items: [0, 4, 5, 6, 7] },
  { label: '站点', items: [3, 1, 2] },
  { label: '系统', items: [8, 9] },
];

export type JumpResult = { id: number; label: string; group: string; keywords?: string; field?: string };
const destinations: JumpResult[] = groups.flatMap(group => group.items.map(id => ({
  id, label: sections[id].label, group: group.label, keywords: sections[id].keywords,
})));
const settings: JumpResult[] = sections.flatMap((section, id) =>
  (section.fields ?? []).map(field => ({ ...field, id })));

function normalize(value: string) {
  return value.normalize('NFKC').trim().toLowerCase();
}

const index = [...destinations, ...settings].map(item => ({
  item,
  label: normalize(item.label).replace(/\s/g, ''),
  field: normalize(item.field ?? ''),
  aliases: normalize(item.keywords ?? '').split(/\s+/),
  section: normalize(sections[item.id].label),
  group: normalize(item.group),
}));

function matchJumps(normalized: string): JumpResult[] {
  const words = normalized.split(/[\s/›>]+/).filter(Boolean);
  if (!words.length) return [];
  const term = words.join('');
  const matches = index.map(({ item, label, field, aliases, section, group }) => {
    // Prefer a field's own name over a broad section alias such as “作者”.
    if (term === label) return { item, rank: 0 };
    // Exact setting keys such as "rss" precede variants like "RSS 标题".
    if (term === field) return { item, rank: 0.5 };
    // A shorthand like “友链” should still reach its section before related settings.
    if (!item.field && aliases.includes(term)) return { item, rank: 1.5 };
    if (label.startsWith(term)) return { item, rank: 1 };
    if (label.includes(term)) return { item, rank: 2 };
    if (aliases.includes(term)) return { item, rank: 3 };
    const mentions = (word: string) => label.includes(word) || aliases.some(alias => alias.includes(word));
    if (words.every(mentions)) return { item, rank: 4 };
    if (words.every(word => mentions(word) || word === section || word === group || (!item.field && group.includes(word)))) {
      return { item, rank: 5 };
    }
    return { item, rank: -1 };
  });
  return matches.filter(match => match.rank >= 0).sort((a, b) => a.rank - b.rank).map(match => match.item);
}

export function searchJumps(query: string): JumpResult[] {
  const normalized = normalize(query);
  if (!normalized) return destinations;
  const results = matchJumps(normalized);
  if (results.length) return results;
  const shorter = normalized.replace(/(?:设置|配置项?)$/, '').trim();
  return shorter && shorter !== normalized ? matchJumps(shorter) : [];
}
