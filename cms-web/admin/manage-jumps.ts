type SettingJump = { field: string; label: string; keywords?: string; group: string };

// The review queue has its own dialog. Other fields match the settings form.
export const friendJumps: SettingJump[] = [
  { field: 'friendReviews', label: '申请审核', group: '友情链接', keywords: '友链申请 审核 待审 通过 拒绝' },
  { field: 'pageDescription', label: '页面介绍', group: '友链页面设置', keywords: '友情链接 简介 描述' },
  { field: 'title', label: '申请标题', group: '友链页面设置', keywords: '申请友链 标题' },
  { field: 'email', label: '联系邮箱', group: '友链页面设置', keywords: '友链申请 邮件 email' },
  { field: 'instructions', label: '申请说明', group: '友链页面设置', keywords: '申请友链 流程' },
  { field: 'agreement', label: '交换约定', group: '友链页面设置', keywords: '友链交换 规则 要求' },
];

export const mediaJumps: SettingJump[] = [
  { field: 'mediaFormats', label: '允许上传的格式', group: '媒体库设置', keywords: '媒体库设置 上传格式 图片格式 支持格式 文件类型 文件后缀 附件 JPG JPEG PNG GIF WebP AVIF PDF ZIP' },
  { field: 'mediaSize', label: '单个文件大小上限', group: '媒体库设置', keywords: '上传大小 图片大小 单张大小上限 文件大小 上传限制 容量 MB KB' },
];

export const cacheJumps: SettingJump[] = [
  { field: 'enabled', label: '缓存开关', group: '应用缓存', keywords: '开启缓存 关闭缓存 Redis 本机内存' },
  { field: 'cacheStorage', label: '缓存与存储', group: '首选项', keywords: '应用缓存 数据库' },
  { field: 'mediaStorage', label: '媒体存储', group: '缓存与存储', keywords: '存储设置 媒体库 图片 文件 上传' },
  { field: 'localDirectory', label: '本地存储目录', group: '媒体存储', keywords: '路径 Docker CMS_MEDIA_DIR 迁回本地' },
  { field: 's3Endpoint', label: 'S3 服务端点', group: '媒体存储', keywords: '对象存储 Endpoint MinIO R2 OSS' },
  { field: 's3CdnUrl', label: 'CDN 加速地址', group: '媒体存储', keywords: 'S3 图片加速 加速域名 自定义域名 cdnUrl' },
  { field: 's3Bucket', label: 'S3 存储桶', group: '媒体存储', keywords: 'Bucket 桶名' },
  { field: 's3Region', label: 'S3 区域', group: '媒体存储', keywords: 'Region 地区' },
  { field: 's3Prefix', label: 'S3 对象前缀', group: '媒体存储', keywords: 'Prefix 路径 文件夹' },
  { field: 's3PathStyle', label: 'S3 寻址方式', group: '媒体存储', keywords: '路径式 虚拟主机式 path-style' },
  { field: 's3AccessKeyId', label: 'S3 Access Key ID', group: '媒体存储', keywords: '密钥 ID' },
  { field: 's3Secret', label: 'S3 Secret Access Key', group: '媒体存储', keywords: '密钥 SecretKey' },
];
