import { useReaderLanguage } from '@/components/site/ReaderLanguage';

// Translate interface strings and known service responses only. User text,
// display names, and site content never pass through this dictionary.
const translations: Record<string, string> = {
  退出登录: 'Sign out',
  读者注册: 'Create an account',
  读者登录: 'Sign in',
  '已有账号，去登录': 'Sign in instead',
  注册读者账号: 'Create a reader account',
  '注册申请已提交，站主批准后即可登录。': 'Request sent. You can sign in after approval.',
  '本站暂未开放注册，已有读者仍可登录。':
    'Registration is closed. Existing readers can still sign in.',
  重新连接: 'Reconnect',
  返回首页: 'Back home',
  在线友链申请: 'Link request',
  收起申请: 'Close request',
  在线申请友链: 'Request a link',
  '登录读者可提交申请，审核通过后公开。': 'Sign in to apply. Approved links appear here.',
  重试: 'Retry',
  '友链申请已提交，正在等待站主审核。': 'Your link request is awaiting review.',
  '上次申请已通过。': 'Your previous request was approved.',
  '上次申请未通过，请核对申请须知后再提交。':
    'The last request was declined. Review the guidelines before reapplying.',
  站点名称: 'Site name',
  站点网址: 'Website',
  头像地址: 'Avatar URL',
  站点简介: 'Short description',
  '请填写 HTTPS 域名地址。每个账号同时只能有一条待审申请。':
    'Use HTTPS URLs. Only one pending request per account is allowed.',
  '正在提交…': 'Submitting…',
  提交友链申请: 'Submit link',
  文章互动: 'Discussion',
  次阅读: 'views',
  条评论: 'comments',
  收起账号: 'Hide account',
  '请先登录再参与互动。': 'Sign in to join the discussion.',
  访客: 'Guest',
  回复: 'Reply',
  回复了另一条评论: 'In reply to another comment',
  评论分页: 'Comment pages',
  上一页: 'Previous',
  下一页: 'Next',
  取消点赞: 'Unlike',
  确认点赞: 'Confirm like',
  点赞: 'Like',
  取消: 'Cancel',
  '评论已公开。': 'Comment published.',
  '评论已提交，站主审核通过后公开。': 'Comment sent for review.',
  取消回复: 'Cancel reply',
  访客昵称: 'Guest name',
  发表评论: 'Comment',
  '分享你的想法…': 'Share your thoughts…',
  '访客评论需逐条审核后公开。': 'Guest comments are reviewed before publication.',
  提交评论: 'Post comment',
  '确认邮件已发出，请在 24 小时内打开邮件里的链接。':
    'Check your email and confirm within 24 hours.',
  '已确认订阅。': 'Subscription confirmed.',
  '已取消订阅。': 'Unsubscribed.',
  邮件订阅: 'Email updates',
  返回订阅设置: 'Back to subscription settings',
  确认退订: 'Confirm unsubscribe',
  确认订阅文章更新: 'Confirm subscription',
  '请先登录申请订阅时的读者账号。': 'Sign in to the account that requested this subscription.',
  '已订阅，文章发布后会通过邮件通知你。': 'You will receive an email when a post is published.',
  '站主已暂停发送邮件。': 'Email delivery has been paused.',
  接收新文章通知: 'Email address',
  重新发送确认邮件: 'Resend confirmation',
  发送确认邮件: 'Send confirmation',
  '原确认链接已过期，请重新发送确认邮件。': 'The link expired. Send a new confirmation.',
  '请在原邮件中确认订阅，或在 5 分钟后重发。':
    'Use the link in your email, or resend after five minutes.',
  取消订阅: 'Unsubscribe',
  取消申请: 'Cancel request',
  提交注册申请: 'Request an account',
  登录: 'Sign in',
  用户名: 'Username',
  '3 至 48 个字符，可用汉字、字母、数字、点、下划线和短横线。':
    'Use 3–48 letters, Chinese characters, numbers, dots, underscores or hyphens.',
  '显示名称（可选）': 'Display name (optional)',
  默认使用用户名: 'Defaults to your username',
  邀请码: 'Invitation code',
  密码: 'Password',
  确认密码: 'Confirm password',
  '读者账号仅用于前台互动。': ' Reader accounts are for the public site only.',
  '暂停新申请，已有读者仍能登录。': 'Registration is closed.',
  '读者可自行注册，无须站主批准。': 'Registration is open.',
  '读者须填写有效邀请码。': 'A valid invitation code is required.',
  '读者须经站主批准后才能登录。': 'The site owner must approve new accounts.',
  '8 至 128 个字符': '8–128 characters',
  '密码须为 8 至 128 个字符。': 'Use 8–128 characters for your password.',
  '两次输入的密码不一致。': 'Passwords do not match.',
  '浏览器限制了存储，登录仅在当前页面有效。':
    'Browser storage is unavailable. This session will end when you leave the page.',
  '登录已过期，请重新登录。': 'Session expired. Please sign in again.',
  '登录响应缺少有效的会话信息。请刷新页面确认账号状态。':
    'The sign-in response did not include a valid session. Refresh to check your account status.',
  '账号接口没有返回有效的安装状态或登录身份。请检查 CMS API 版本后重试。':
    'The account service returned invalid installation or session data. Check the CMS API version and retry.',
  'API 未返回有效的 JSON。请检查 runtime-config.json 中的 apiBaseUrl 和 API 转发规则。':
    'The API returned invalid JSON. Check apiBaseUrl in runtime-config.json and the API proxy settings.',
  '账号类型不匹配，请检查登录入口。': 'Use the correct sign-in page for your account.',
  '已在本机退出，未能确认服务端会话注销。':
    'Signed out locally. Server sign-out could not be confirmed.',
  '暂时无法连接服务，请检查 API 地址和网络后重试。':
    'Unable to connect. Check your connection and the API address, then try again.',
  '操作未完成，请重试。': 'The request failed. Try again.',
  请登录有效账号后再操作: 'Please sign in to continue.',
  '账号、密码或登录身份不正确': 'Check your username, password and sign-in page.',
  '登录请求较多，请稍后重试': 'Too many sign-in requests. Try again later.',
  '密码长度须为 8 到 128 个字符': 'Use 8–128 characters for your password.',
  '用户名须为 3 到 48 个字符，仅支持字母、汉字、数字、下划线、点和短横线':
    'Use 3–48 letters, Chinese characters, numbers, dots, underscores or hyphens.',
  无法创建账号: 'Unable to create this account.',
  暂时无法处理账号请求: 'Account services are temporarily unavailable.',
  该用户名已被使用: 'Username already in use.',
  登录信息有误: 'Check your username and password.',
  用户名或密码错误: 'Incorrect username or password.',
  用户名已被使用: 'Username already in use.',
  账号正在等待站主审核: 'This account is awaiting approval.',
  当前账号不能登录: 'This account cannot sign in.',
  '昵称最多 48 个字符': 'Use up to 48 characters for the nickname.',
  站点暂未开放注册: 'Registration is closed.',
  '邀请无效、已使用或已过期': 'Invitation is invalid, used or expired.',
  请填写有效邮箱: 'Enter a valid email address.',
  '确认链接无效或已过期，请重新申请': 'Invalid or expired link. Request a new confirmation.',
  退订链接无效: 'Invalid unsubscribe link.',
  '确认邮件发送失败，请在 5 分钟后重试或联系站主':
    'Email delivery failed. Retry in five minutes or contact the site owner.',
  '已订阅或刚刚发送过确认邮件，请稍后再试':
    'Already subscribed or a confirmation email was sent recently. Try again later.',
  '刚刚发送过确认邮件，请在 5 分钟后重试':
    'A confirmation was recently sent. Try again in five minutes.',
  站主已暂停邮件订阅: 'Subscriptions are paused.',
  邮件服务暂未配置: 'Email delivery is unavailable.',
  请先设置站点公开地址: 'The site owner needs to configure a public site URL.',
  这项互动已关闭: 'This interaction is disabled.',
  '评论需要 1 到 4000 个字符': 'Use 1–4,000 characters for your comment.',
  '请输入 1 到 48 个字符的昵称': 'Use 1–48 characters for your nickname.',
  无法回复未公开的评论: 'You can only reply to a public comment.',
  本站已关闭在线友链申请: 'Link requests are closed.',
  '站点名称须为 1 至 64 个字符': 'Use 1–64 characters for the site name.',
  '站点简介须为 1 至 300 个字符': 'Use 1–300 characters for the description.',
  '站点和头像请使用不带账号、密码或自定义端口的 HTTPS 域名地址':
    'Use HTTPS domain names without credentials or custom ports for the site and avatar.',
  该站点已在友情链接中: 'This site is already listed.',
  这个账号或站点已有待审核的申请: 'This account or site already has a pending request.',
  '人机验证失败或已过期，请重试': 'Verification failed or expired. Try again.',
  '验证服务暂时不可用，请稍后重试': 'Verification is unavailable. Try again later.',
  '验证设置已更新，请刷新后重试': 'Verification settings changed. Reload and try again.',
  '配置已更新，请刷新页面。': 'Settings changed. Reload this page.',
  '验证已过期。': 'Verification expired.',
  '暂时无法验证。': 'Verification is unavailable.',
  重新验证: 'Try again',
};

function original(text: string) {
  return text;
}
export function translate(text: string) {
  return Object.hasOwn(translations, text)
    ? translations[text] : text.replace(/^请求失败（(\d{3})）$/, 'Request failed ($1).');
}
export function useReaderCopy() {
  return useReaderLanguage().english ? translate : original;
}
