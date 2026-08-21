# QuillStack Blog 入门指南

欢迎使用 **QuillStack**！这是一个基于 Next.js 构建的现代化博客系统。

## 特性介绍

QuillStack 提供了以下核心功能：

### 阅读时间计算

每篇文章都会自动计算预计阅读时间，帮助读者规划阅读时间。

### Admonitions 提示框

支持 5 种提示框类型，让你的文档更加专业：

> [!INFO]
> 这是一个信息提示框，用于展示一般性的提示信息。

> [!WARNING]
> 这是一个警告提示框，用于提醒用户注意可能的问题。

> [!TIP]
> 这是一个技巧提示框，用于分享实用的技巧和建议。

> [!DANGER]
> 这是一个危险提示框，用于警告用户可能造成严重后果的操作。

> [!NOTE]
> 这是一个备注提示框，用于补充说明相关信息。

### 代码块复制

代码块右上角提供一键复制按钮，方便读者复制代码。

### 标签系统

为文章添加标签，方便按主题浏览相关内容。

### 搜索功能

支持全文搜索，快速找到感兴趣的文章。

### 相关文章推荐

在文章底部展示同分类的其他文章，增加内容发现机会。

### 归档页面

按年月时间线展示所有文章，方便浏览历史内容。

### 图片灯箱

点击图片可以放大查看，提供更好的阅读体验。

## 开始使用

### 安装依赖

```bash
npm install
```

### 校验 YAML 配置

```bash
npm run validate:config
```

### 开发模式

```bash
npm run dev
```

### 构建项目

```bash
npm run build
```

## 配置说明

QuillStack 现在仅支持 YAML 配置：站点配置位于 `content/settings.yaml`，文章元数据位于 `content/sitedoc.yaml`，友链配置位于 `content/friends.yaml`。项目不再读取旧的 JSON 配置文件；迁移后请重启开发服务器或重新构建。

配置中的已知字段会在加载时校验，错误会直接指出文件和字段路径；未知的自定义字段会被保留。可运行 `npm run validate:config` 单独检查全部配置。

站点配置包括：

- 站点基本信息
- 导航菜单
- 作者信息
- 页脚设置
- SEO 配置

## 文章管理

文章数据存储在 `content/sitedoc.yaml`，文章内容存储在 `content/posts/` 目录下。

### 添加新文章

1. 在 `content/posts/` 目录下创建 Markdown 文件
2. 在 `content/sitedoc.yaml` 中添加文章元数据（`contentPath` 默认相对于 `content/posts/`，例如 `10.md`；也可填写 `content/doc/2026/中文文章.md` 这类项目相对路径）
3. 重新构建项目

文章规范地址 `/posts/{slug}` 始终开启；`/posts/{id}`、`/post/{id}` 和 `/post/{slug}` 默认关闭，可通过 `settings.yaml` 的 `articleRoutes` 分别开启。ID 与 slug 以字母或数字开头，仅使用字母、数字、点、短横线、下划线或波浪线，并且忽略大小写后不能互相冲突。

## 技术栈

- **框架**: Next.js 15
- **语言**: TypeScript
- **样式**: Tailwind CSS
- **组件**: shadcn/ui
- **图标**: Lucide React

## 总结

QuillStack 是一个功能丰富、易于使用的博客系统，适合个人博客和技术文档站点。

如有问题，欢迎提交 Issue 或 PR！
