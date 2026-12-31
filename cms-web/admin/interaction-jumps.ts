import { providerKeys, providers, sceneKeys, scenes } from '../community/rules';

export const interactionTabs = {
  settings: '互动设置', verification: '人机验证', comments: '评论审核', users: '读者管理', stats: '访问统计',
};
type Tab = keyof typeof interactionTabs;
type InteractionJump = {
  field: string; label: string; keywords?: string; group: string; tab: Tab;
};

const tabKeywords: Record<Tab, string> = {
  settings: '全站互动规则 注册设置',
  verification: '验证码 验证服务 captcha',
  comments: '评论管理 待审核 批准 拒绝 删除 公开',
  users: '读者审核 用户 注册申请 停用 启用 邀请码',
  stats: '浏览量 访客数 访问量 点赞数 公开评论 PV UV',
};

function rule(field: string, label: string, keywords: string): InteractionJump {
  return { field, label, keywords, tab: 'settings', group: interactionTabs.settings };
}
function captcha(field: string, label: string, keywords: string): InteractionJump {
  return { field, label, keywords, tab: 'verification', group: interactionTabs.verification };
}

// Only field names and static search aliases belong here, never site configuration values.
export const interactionJumps: InteractionJump[] = [
  ...(Object.keys(interactionTabs) as Tab[]).map(tab => ({
    field: 'interaction-tab-' + tab, label: interactionTabs[tab], keywords: tabKeywords[tab], group: '互动管理', tab,
  })),
  rule('interaction-registration', '读者注册方式', '关闭注册 开放注册 邀请注册 邀请码 人工审核注册'),
  rule('interaction-access', '点赞与评论的共同登录要求', '允许访客互动 游客 仅限登录读者'),
  rule('interaction-likes', '开启点赞', '点赞开关 关闭点赞'),
  rule('interaction-comments', '开启评论', '评论开关 关闭评论'),
  rule('interaction-stats', '记录访问统计', '统计开关 浏览量 访客数'),
  rule('interaction-friendRequests', '允许读者申请友链', '在线申请 友情链接 申请审核'),
  rule('interaction-friendAutoApprove', '自动通过受信任域名的友链申请', '友链自动审核 自动审批 免审'),
  rule('interaction-friendTrustedDomains', '受信任域名', '友链白名单 友链域名 自动审核'),
  rule('interaction-review', '已登录读者的评论审核', '评论审核规则 首次审核 全部审核 免审'),
  captcha('captcha-provider', '全局默认服务', '默认验证服务 验证码 继承 应用范围'),
  ...sceneKeys.map(scene => captcha('captcha-scene-' + scene, scenes[scene] + '验证', '应用范围 验证码 场景')),
  captcha('captcha-cap-endpoint', 'Cap 实例根地址', '验证实例 地址 endpoint'),
  captcha('captcha-cap-source', 'Cap 组件资源来源', '验证实例 CDN Widget WebAssembly'),
  ...providerKeys.flatMap(name => [
    captcha('captcha-' + name + '-key', name === 'geetest' ? '极验验证 ID' : providers[name] + ' 站点公钥',
      name + ' siteKey 公钥 验证 ID'),
    captcha('captcha-' + name + '-secret', providers[name] + ' 服务端密钥', name + ' secret 私钥 清除密钥'),
  ]),
  captcha('captcha-turnstile-hostnames', 'Turnstile 允许的主机名', 'Cloudflare 域名 白名单 hostnames'),
];
