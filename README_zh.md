<img src="https://socialify.git.ci/SnowBall-Bqiu/QuillStack/image?custom_language=Next.js&description=1&font=Source+Code+Pro&forks=1&issues=1&language=1&logo=https%3A%2F%2Frepository-images.githubusercontent.com%2F1170537249%2Fef56bd08-6f8f-4112-a075-ebb06c73566b&name=1&owner=1&pattern=Floating+Cogs&pulls=1&stargazers=1&theme=Auto" alt="QuillStack" width="2740" height="420" />

[![Full verification](https://github.com/SnowBall-Bqiu/QuillStack/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/SnowBall-Bqiu/QuillStack/actions/workflows/verify.yml) · [全量验证说明](docs/ci.md)

👋👋🏻👋🏼👋🏽👋🏾👋🏿

**中文** | [English](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/README.md)

你好，欢迎来到 QuillStack！这是一个由 SnowBall (@SnowBall-Bqiu) 发起的 NextJS 项目。

运行 `npm run build` 即可生成纯静态博客。开发 CMS 时，`npm run dev:cms` 同时启动 Vite 前端热更新与 Rust 后端自动重启。首次使用请先完成[开发环境准备](docs/deployment.md#直接构建和开发)。

**QuillStack 仍在完善中。** Linux 二进制包和 Docker 包都内置 CMS 前端和后端。读者页面、管理后台和 API 共用 `9100` 端口，本版起只支持同源一体部署。纯静态版仍可独立使用。[下载发布包](https://github.com/SnowBall-Bqiu/QuillStack/releases) · [安装说明](docs/release-packages.md) · [官方插件开发示例「白球」](plugins/baiqiu/README.md)

[v2027.01.01 的 Compose 文件](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/quillstack-v2027.01.01-compose.yaml) 默认使用 `ghcr.io/snowball-bqiu/quillstack:v2027.01.01`。需要跟随最新稳定版时，可将 CMS 镜像改为 `ghcr.io/snowball-bqiu/quillstack:latest`。Docker 会自动选择 Linux amd64 或 arm64。纯静态站请下载[独立静态压缩包](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/quillstack-v2027.01.01-static.tar.gz)，直接部署其中的 `html/` 目录。

源码部署先运行 `npm run setup:cms`，再执行 `docker compose up -d --build`。Compose 只启动 CMS。首次启动自动创建 SQLite 数据库，保存在 Compose 文件旁的 `./data/cms.db`，本地上传文件保存在 `./data/media/`。**从命名卷升级时，请先停服并[复制原数据](docs/release-runbook.md#从旧数据卷迁移到-data)，再启动新容器。**

v2027.01.01 保留原 Git 标签。新版部署包的构建提交见[发布说明](https://github.com/SnowBall-Bqiu/QuillStack/releases/tag/v2027.01.01)，下载后请使用[新版 SHA256SUMS](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/SHA256SUMS) 校验。

[双版本部署与写作](docs/deployment.md) · [选择性导入和导出](docs/migration.md) · [读者语言与离线阅读](docs/reader-languages.md) · [读者互动与验证](docs/community.md) · [Rust 服务配置](services/cms/README.md) · [插件开发规范](docs/plugins.md) · [验收记录](docs/acceptance.md)

[功能与配置指南](docs/roadmap-guide.md) · [原计划逐项验收](docs/roadmap-completion-2026-12-31.md) · [Umami 接入](docs/umami.md) · [复查与回归结果](docs/recheck-2026-12-31.md)

[上线、升级与恢复](docs/release-runbook.md) · [部署前验收报告](docs/preflight-2026-12-31.md)

[仓库地址](https://github.com/SnowBall-Bqiu/QuillStack)

[提交历史](https://github.com/SnowBall-Bqiu/QuillStack/commits/main)

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=SnowBall-Bqiu/QuillStack&type=Date)](https://star-history.com/#SnowBall-Bqiu/QuillStack&Date)

## 贡献者

[![Contributors](https://contrib.rocks/image?repo=SnowBall-Bqiu/QuillStack)](https://github.com/SnowBall-Bqiu/QuillStack/graphs/contributors)


> 特别说明：编译之后（out目录下）以及您编写的博文（content目录下）的所有文件的所有权归您所有，您可以将其代码可见性随意设置为私有。使用此项目请务必保留页脚的项目地址以及名称。

> Special Note: All files in the "out" directory after compilation, as well as the blog posts you wrote in the content directory, are owned by you. You can freely set their code visibility to private. When using this project, be sure to retain the project address and name in the footer.
---

## 🛠️ 技术栈

| 技术 | 描述 |
|------|------|
| [Next.js 15](https://nextjs.org) | React 框架，支持 App Router |
| [Tailwind CSS](https://tailwindcss.com) | 实用优先的 CSS 框架 |
| [TypeScript](https://www.typescriptlang.org) | 类型安全的 JavaScript |
| [shadcn/ui](https://ui.shadcn.com) | 精美的 UI 组件（基于 Radix UI） |
| [@vercel/og](https://vercel.com/og) | Open Graph 图片生成 |
| [marked](https://marked.js.org) | Markdown 解析器 |
| [date-fns](https://date-fns.org) | 日期工具库 |

---

## ✨ 功能特性

- 📱 **响应式设计** - 移动端优先，适配所有设备
- 🌙 **暗色/亮色主题** - 基于 `next-themes` 的自动主题切换
- 🔍 **SEO 优化** - JSON-LD、Open Graph、Twitter Cards、可配置 sitemap 生成功能
- 🖼️ **自动 OG 图片** - 自动生成社交分享卡片
- 📚 **文章目录** - 自动提取 Markdown 标题生成文章侧边目录
- ⬆️ **返回顶部按钮** - 支持配置显示阈值的悬浮返回顶部按钮
- 🧭 **嵌套导航菜单** - 顶部导航支持分组下拉菜单
- **搜索与阅读** 支持精确与模糊全文搜索、移动目录、字号与行距、护眼与高对比度、代码行号和独立配色
- **文章工具** 支持公式、音视频、系列导航、单篇与多篇合订 EPUB 和打印 PDF
- **模板** 支持经典、杂志、紧凑布局和文章、文档、产品页模板
- **可选集成** 支持 GitHub 评论、Issue 友链申请、CMS 阅读与点赞、邮件订阅入口和经同意的统计
- 📄 **Markdown 支持** - 完整 Markdown 语法，支持代码高亮
- 🎬 **B站视频嵌入** - 支持在文章中嵌入 B站视频，可自定义播放器尺寸
- 📑 **分类系统** - 按分类组织文章
- 📊 **分页功能** - 可配置的每页文章数

---

## 快速开始

静态站、ISR 和 CMS 都可选用 [Umami](docs/umami.md)。云版填写 `readerServices.umamiWebsiteId`，自托管再填 `umamiScriptUrl`。后台可直接将跟踪代码粘贴到「Umami 网站 ID」。读者同意后才会加载，公开配置中请勿填入 API 密钥。

建议使用 Node.js 22.12 或更新的 22.x。默认部署 `out/` 即可。`npm run build:incremental` 可复用验证通过的静态产物。需要按访问更新页面时，可在有 Node 服务的环境选用[增量静态再生](docs/roadmap-guide.md#服务端按需更新)。

```bash
# 安装依赖
npm ci

# 校验 YAML 内容配置
npm run validate:config

# 开发模式
npm run dev

# 构建生产版本
npm run build

# 在本机预览静态产物
npm run start
```

---

## 配置指南

### 站点配置 (`content/settings.yaml`)

> 站点配置、文章清单和友链分别使用 `content/settings.yaml`、`content/sitedoc.yaml` 和 `content/friends.yaml`。如需从公开 JSON 快照或 CMS 生成独立静态工程，参阅[多数据源](docs/roadmap-guide.md#多数据源)。

运行 `npm run validate:config` 可校验全部三份配置。已知字段不合法时，开发与生产构建会指出配置文件和字段路径并终止；未知的自定义字段会原样保留。

站点的主配置文件，包含以下部分：

#### 基本信息

| 字段 | 描述 | 示例 |
| ----------------- | ------------------- | --------------------------------- |
| `siteTitle` | 网站标题 | `"我的博客"` |
| `siteDescription` | 网站描述（用于 SEO） | `"这是一个个人博客..."` |

#### 头部信息 (`header`)

| 字段 | 描述 | 示例 |
| -------------- | ------------ | ---------------------------------- |
| `title` | 博主姓名 | `"你的名字"` |
| `bio` | 个人简介 | `"我是一名软件工程师..."` |
| `avatarUrl` | 头像 URL | `"https://example.com/avatar.jpg"` |
| `avatarHint` | 头像 alt / 图片提示文本 | `"作者头像"` |
| `heroImageUrl` | 首页横幅图片 | `"https://example.com/hero.jpg"` |
| `heroImageHint` | 横幅 alt / 图片提示文本 | `"编程工作台"` |

#### 作者信息 (`author`)

| 字段 | 描述 |
| ----------- | -------- |
| `name` | 作者姓名 |
| `avatarUrl` | 作者头像 |
| `avatarHint` | 作者头像 alt / 图片提示文本 |

#### 分页设置 (`pagination`)

| 字段 | 描述 | 默认值 |
| -------------- | -------------- | ------ |
| `postsPerPage` | 每页文章数 | `10` |

#### 返回顶部设置 (`backToTop`)

| 字段 | 描述 | 默认值 |
| -------------- | -------------- | ------ |
| `showAfter` | 页面滚动多少像素后显示悬浮返回顶部按钮 | `400` |

#### 导航菜单 (`navigation`)

```yaml
navigation:
  - id: "1"
    label: "首页"
    href: "/"
  - id: "2"
    label: "资源"
    items:
      - id: "2-1"
        label: "全部分类"
        href: "/category"
      - id: "2-2"
        label: "友链"
        href: "/friends"
```

| 字段 | 描述 |
| ------- | ------------------------ |
| `id` | 导航项唯一标识 |
| `label` | 导航显示文本 |
| `href` | 直达链接项的目标地址 |
| `items` | 分组菜单下的子导航项数组 |

> ⚠️ 每个导航项必须至少提供 `href` 或 `items` 其中之一。

#### 分类配置 (`categories`)

```yaml
categories:
  - id: "tech"
    name: "技术"
    color: "#3b82f6"
  - id: "server"
    name: "服务器"
    color: "#8b5cf6"
  - id: "thoughts"
    name: "随笔"
    color: "#f97316"
```

| 字段 | 描述 |
| ------- | ------------------------ |
| `id` | 分类标识符（用于文章关联） |
| `name` | 分类显示名称 |
| `color` | 分类颜色（十六进制） |

#### 页脚配置 (`footer`)

静态版编辑 `content/settings.yaml` 中的 `footer`。CMS 版进入 **站点设置 → 页脚设置**，预览后点击 **保存设置**。站内 RSS 订阅源开关位于 **站点设置 → 文章与订阅**，对应 `seo.rss.enabled`。

```yaml
footer:
  enabled: true
  showHalo: true
  text: "© 2025 我的博客。保留所有权利。"
  brandName: "我的博客"
  brandHref: "/"
  brandDescription: "一个基于 Next.js 的轻量博客。"
  logoIcon: "https://example.com/logo.svg"
  madeIn: "Open Source"
  showRss: true
  rssLabel: "订阅 RSS"
  rssHref: ""
  socialLinks:
    - id: "social-1"
      label: "GitHub"
      href: "https://github.com/example"
  linkSections:
    - id: "section-1"
      title: "资源"
      links:
        - id: "link-1-1"
          label: "文档"
          href: "https://nextjs.org/docs"
  legalLinks:
    - id: "quillstack"
      label: "由 QuillStack 驱动"
      href: "https://github.com/SnowBall-Bqiu/QuillStack"
    - id: "legal-1"
      label: "AGPL-3.0"
      href: "https://www.gnu.org/licenses/agpl-3.0.html"
```

| 字段 | 描述 |
| ------- | ------------------------ |
| `enabled` | 显示页脚，默认 `true` |
| `showHalo` | 显示背景光晕，默认 `true` |
| `text` | 页脚版权文本 |
| `brandName` | 页脚品牌名称 |
| `brandHref` | 品牌链接，默认 `/`，填 `""` 可取消链接 |
| `brandDescription` | 页脚品牌简介 |
| `logoIcon` | 可填 `Code`（默认）、`Feather`、`Anchor`、以 `/` 开头的图片路径或 HTTP(S) 图片地址。填 `""` 隐藏图标 |
| `madeIn` | 版权下方的附加文字 |
| `showRss` | 显示页脚 RSS 入口，默认 `true` |
| `rssLabel` | RSS 图标提示和无障碍名称，默认 `订阅 RSS` |
| `rssHref` | 留空时跟随站内订阅源开关。填写外部订阅地址后，即使关闭站内订阅源也能显示入口 |
| `socialLinks` | 社交链接列表，长标签会自动换行 |
| `linkSections` | 每组包含 `id`、`title` 和 `links`。用 `title: ""` 显示无标题分组 |
| `legalLinks` | 项目署名、许可证等链接。请保留 QuillStack 名称和项目地址 |

每条链接包含 `id`、`label` 和 `href`。地址支持站内路径、相对路径、`#` 锚点、`?` 查询、HTTP(S)、`mailto` 和 `tel`。请勿使用其他协议、以 `//` 开头的地址或反斜杠。标签或地址为空的链接不会显示。

#### 主题配置 (`theme`)

| 字段 | 描述 | 示例 |
| -------------- | -------- | ----------------- |
| `bodyFont` | 正文字体 | `"PT Sans"` |
| `headlineFont` | 标题字体 | `"Space Grotesk"` |

#### SEO 配置 (`seo`)

| 字段 | 描述 |
| --------------- | -------------- |
| `siteUrl` | 静态构建必填，使用 HTTP(S) 域名根地址，例如 `https://blog.example.com` |
| `ogImageGenerationLimit` | 纯静态版构建时生成专属 OG 图的文章数量上限 |
| `ogImageCacheLimit` | CMS 单个实例最多缓存的分享图数量。填 `0` 仍会生成图片，返回后不保留 |
| `fallbackOgImage` | 本地生成图或封面不可用时的兜底分享图地址 |
| `keywords` | SEO 关键词数组 |
| `twitterHandle` | Twitter 账号 |

#### 文章路由配置 (`articleRoutes`)

规范地址 `/posts/{slug}` 始终开启；下列三个别名默认关闭，可在 `content/settings.yaml` 中独立启用：

```yaml
articleRoutes:
  postsId: false
  postSlug: false
  postId: false
```

| 字段 | 控制的地址 | 默认值 |
| --------------- | -------------- | -------------- |
| `postsId` | `/posts/{id}` | `false` |
| `postSlug` | `/post/{slug}` | `false` |
| `postId` | `/post/{id}` | `false` |

#### Sitemap 配置 (`sitemap`)

使用这个配置块来控制每次构建时是否自动生成 `sitemap.xml`。

```yaml
sitemap:
  enabled: true
  changefreq: "weekly"
  priority: 0.7
```

| 字段 | 可选值 / 范围 | 说明 |
| --------------- | -------------- | -------------- |
| `enabled` | `true` / `false` | 是否在执行 `npm run build` 时自动生成 `sitemap.xml` |
| `changefreq` | `always`、`hourly`、`daily`、`weekly`、`monthly`、`yearly`、`never` | 分类页、友链页、文章页默认写入的 `<changefreq>` 值，用于告诉搜索引擎该页面通常的更新频率 |
| `priority` | `0.0` - `1.0` | 文章页默认使用的 `<priority>` 值，数值越高表示该页面在站内相对越重要 |


说明：

- 构建时脚本会自动读取 `content/settings.yaml`。
- 当 `enabled` 为 `false` 时，会跳过 sitemap 生成。
- 生成后的文件会写入 `out/sitemap.xml`，同时同步到 `public/sitemap.xml`。
- 即使关闭 sitemap，也请为 RSS 和规范链接填写正式站点根地址。该地址不能包含部署子目录、账号密码、查询串或片段。
- `changefreq` 可选值说明：
  - `always`：几乎每次访问都可能变化
  - `hourly`：通常每小时更新
  - `daily`：通常每天更新
  - `weekly`：通常每周更新
  - `monthly`：通常每月更新
  - `yearly`：通常每年更新
  - `never`：通常长期不更新

#### OG 图片配置 (`ogImage`)


生成社交媒体分享卡片的样式配置。

---

## 文章管理教程

### 文章结构

博客文章由两部分组成：

1. **文章元数据**：`content/sitedoc.yaml` 中的 `articles` 数组
2. **文章内容**：`content/posts/` 目录下的 `.md` 文件

### 添加新文章

#### 第 1 步：创建 Markdown 文件

在 `content/posts/` 目录下创建一个新的 `.md` 文件，例如 `10.md`：

```markdown
## 我的第一篇文章

这里是文章内容，支持完整的 Markdown 语法。

### 小标题

- 列表项 1
- 列表项 2

**粗体**和*斜体*文本。

\`\`\`javascript
// 代码块
console.log("Hello World");
\`\`\`
```

如果你的代码真的~~很长，渲染后的文章代码块会自动显示一个小的水平滚动条，允许你左右滑动查看完整代码，像这样：

```markdown
这是一个超级超级长的代码块\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/
```

#### 第 2 步：注册文章元数据

添加到 `content/sitedoc.yaml` 中的 `articles` 数组：

```yaml
articles:
  - id: "10"
    slug: "my-first-post"
    title: "我的第一篇文章"
    contentPath: "10.md"
    publishedAt: "2024-08-10T12:00:00.000Z"
    excerpt: "这是文章摘要，显示在文章列表中。"
    imageUrl: "https://images.unsplash.com/photo-xxx"
    imageHint: "图片描述"
    categoryId: "tech"
```

#### 字段说明

| 字段 | 必填 | 描述 |
| ------------- | ---- | -------------------------------------- |
| `id` | ✅ | 文章唯一标识符；以字母或数字开头，仅使用字母、数字、点、短横线、下划线或波浪线 |
| `slug` | ✅ | URL 路径标识符，字符规则同 `id`，例如 `my-first-post` |
| `title` | ✅ | 文章标题 |
| `contentPath` | ✅ | Markdown 路径；默认相对于 `content/posts/`，以 `content/` 开头时相对于项目根目录，支持中文文件名 |
| `publishedAt` | ✅ | 发布时间（ISO 8601 格式） |
| `excerpt` | ✅ | 文章摘要（显示在列表页面） |
| `imageUrl` | ⬜ | 封面图片 URL 或以 `/` 开头的站内路径 |
| `imageHint` | ⬜ | 图片描述（用于无障碍） |
| `categoryId` | ⬜ | 分类 ID，对应 `settings.yaml` 中的分类 |
| `updatedAt` | ⬜ | 最后更新时间（ISO 8601 格式） |
| `tags` | ⬜ | 文章标签数组，默认为空数组 |

> ⚠️ 可选字段未使用时请直接省略，不要给 URL 或日期字段填写空值，否则配置校验会失败。

#### 文章访问地址

每篇文章支持以下访问形式：

- 规范地址：`/posts/{slug}`
- 可选别名：`/posts/{id}`、`/post/{id}`、`/post/{slug}`

三个别名默认关闭，通过 `settings.yaml` 的 `articleRoutes` 单独开启。启用后的别名页面会显示同一篇文章，但 canonical、Open Graph、结构化数据、sitemap 和 RSS 始终使用 `/posts/{slug}`。ID 和 slug 不能以点结尾、不能使用 Windows 保留设备名，并且在 Unicode 规范化及忽略大小写后不得互相冲突；同一篇文章允许 `id` 与 `slug` 完全相同。

### 文章排序

文章按 `publishedAt` 时间降序排列，最新的文章显示在最前面。

### 删除文章

1. 从 `sitedoc.yaml` 的 `articles` 数组中移除对应的条目
2. （可选）删除对应的 `.md` 文件

### 修改文章

1. 直接编辑对应的 `.md` 文件来修改内容
2. 如需修改标题、摘要等，编辑 `sitedoc.yaml` 中对应的条目

---

## B站视频嵌入

项目支持在 Markdown 文章中嵌入 B站视频，使用类似图片语法的自定义标签即可实现。

### 使用方法

```markdown
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7 =500x281)
```
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7)
### 尺寸参数

- 在 URL 后加空格，输入 `=宽x高` 即可指定播放器尺寸
- 示例：`=500x281` 表示宽度 500 像素，高度 281 像素
- 如果不指定尺寸，默认使用 800×450 像素

### 支持的 URL 格式

- `https://www.bilibili.com/video/BVxxxxxx`
- `https://bilibili.com/video/BVxxxxxx`

### 示例

```markdown
<!-- 自定义尺寸 -->
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7 =500x281)

<!-- 使用默认尺寸 -->
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7)
```

---

## 友链

项目包含一个友链系统，配置在 `content/friends.yaml` 中。

### 配置

```yaml
description: "友链描述"
applyInfo:
  title: "申请友链"
  description: "如何申请..."
  email: "your@email.com"
  agreement: "协议文本"
links:
  - id: "friend-id"
    name: "友链名称"
    description: "友链描述"
    avatar: "https://example.com/avatar.png"
    url: "https://example.com"
    tags:
      - "标签1"
      - "标签2"
```

### 添加友链

1. 编辑 [`content/friends.yaml`](content/friends.yaml)
2. 在 `links` 数组中添加一个新的对象
3. 保存文件 - 友链页面会自动更新

---

## OG 图片生成

直接复制公开页面的网址即可分享。CMS 在首份 HTML 中提供 Open Graph 和 Twitter Card 标签，所有已发布文章都可以按需生成 1200×630 的 JPEG 分享图。请将站点公开地址设置为社交平台能访问的域名。旧配置未填写 `seo.ogImageCacheLimit` 时会沿用 `seo.ogImageGenerationLimit` 的数值作为缓存上限。

纯静态版在构建时生成分享图，也可手动执行以下命令。

```bash
# 生成 OG 图片
npm run build:og
```

### 配置

OG 图片设置在 [`content/settings.yaml`](content/settings.yaml) 的 `ogImage` 部分：

```yaml
ogImage:
  slogan: "你的标语"
  primaryColor: "#3b82f6"
  backgroundColor: "#0f172a"
  gradientEndColor: "#1e293b"
  textColor: "#f8fafc"
  secondaryTextColor: "#94a3b8"
  tertiaryTextColor: "#64748b"
```

---

## 部署

### Vercel（推荐）

1. Fork GitHub 仓库
2. 前往 [Vercel](https://vercel.com) 导入仓库
3. Vercel 会自动检测 Next.js 并配置构建设置
4. 点击部署

### Netlify

1. Fork GitHub 仓库
2. 前往 [Netlify](https://netlify.com) 导入仓库
3. 构建命令：`npm run build`
4. 发布目录：`out`
5. 点击部署

---

## 注意事项

1. 修改配置后重启开发服务器
2. 如设置 `categoryId`，其值必须与 `settings.yaml` 中的分类 `id` 匹配
3. 图片建议使用 CDN 链接，避免在仓库中放置大图片
4. 发布时间格式：`YYYY-MM-DDTHH:mm:ss.sssZ`
5. 开发服务器运行在 9002 端口：`npm run dev`

---

## 许可证

[AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html) - 详见 [LICENSE](LICENSE) 文件。

> **注意**：本项目采用 AGPL-3.0 许可证。如果您使用本项目提供网络服务，必须在相同许可证下开源您的修改。
> **特别说明**：编译之后（out目录下）以及您编写的博文（content目录下）的所有文件的所有权归您所有，您可以将其代码可见性随意设置为私有。使用此项目请务必保留页脚的项目地址以及名称。

---

## 请我喝杯咖啡

| 微信 | <img src="https://github.com/user-attachments/assets/29c0f96f-4d85-4f99-9dee-23cde279fdd1" alt="mm_reward_qrcode_1772603144418" style="zoom: 33%;" /> |
| -------------- | ------------------------------------------------------------ |
