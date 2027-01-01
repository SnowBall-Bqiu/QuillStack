
<img src="https://socialify.git.ci/SnowBall-Bqiu/QuillStack/image?custom_language=Next.js&description=1&font=Source+Code+Pro&forks=1&issues=1&language=1&logo=https%3A%2F%2Frepository-images.githubusercontent.com%2F1170537249%2Fef56bd08-6f8f-4112-a075-ebb06c73566b&name=1&owner=1&pattern=Floating+Cogs&pulls=1&stargazers=1&theme=Auto" alt="QuillStack" width="2740" height="420" />

[![Full verification](https://github.com/SnowBall-Bqiu/QuillStack/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/SnowBall-Bqiu/QuillStack/actions/workflows/verify.yml) · [CI guide](docs/ci.md)

👋👋🏻👋🏼👋🏽👋🏾👋🏿

**English** | [中文](README_zh.md)

Hello, welcome to QuillStack! This is a NextJS project initiated by SnowBall (@SnowBall-Bqiu).

Run `npm run build` to generate a standalone static site. For local CMS development, `npm run dev:cms` starts Vite and the Rust watcher together. See the [development setup](docs/deployment.md#直接构建和开发).

**QuillStack is still a work in progress.** Both Linux and Docker packages run the CMS reader, admin interface and API together on port `9100`. This version requires one origin for the entire CMS. The static edition remains available on its own. [Downloads](https://github.com/SnowBall-Bqiu/QuillStack/releases) · [Installation](docs/release-packages.md) · [Baiqiu, the official plugin example](plugins/baiqiu/README.md)

The [v2027.01.01 Compose file](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/quillstack-v2027.01.01-compose.yaml) pins the CMS to `ghcr.io/snowball-bqiu/quillstack:v2027.01.01`. To follow the latest stable release, use `ghcr.io/snowball-bqiu/quillstack:latest`. Docker selects Linux amd64 or arm64 automatically. For a static site, download the [standalone HTML archive](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/quillstack-v2027.01.01-static.tar.gz) and serve its `html/` directory.

For a source install, run `npm run setup:cms`, then `docker compose up -d --build`. Compose starts only the CMS. On first start it creates the SQLite database at `./data/cms.db` and local uploads in `./data/media/` next to the Compose file. **Upgrading from a named volume?** Stop the old service and [copy its data](docs/release-runbook.md#从旧数据卷迁移到-data) before starting the new container.

The original v2027.01.01 Git tag is unchanged. See the [release notes](https://github.com/SnowBall-Bqiu/QuillStack/releases/tag/v2027.01.01) for the matching build commit and check your downloads with [SHA256SUMS](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/SHA256SUMS).

[Docker Compose](docker-compose.yml) · [Deployment](docs/deployment.md) · [Migration](docs/migration.md) · [Community and verification](docs/community.md) · [Rust service](services/cms/README.md) · [Plugin SDK and examples](docs/plugins.md) (guides in Chinese)

[Feature and setup guide](docs/roadmap-guide.md) · [Roadmap verification](docs/roadmap-completion-2026-12-31.md) · [Umami](docs/umami.md) · [Regression report](docs/recheck-2026-12-31.md) (Chinese)

[Release and recovery guide](docs/release-runbook.md) · [Deployment verification report](docs/preflight-2026-12-31.md) (Chinese)

[Repository](https://github.com/SnowBall-Bqiu/QuillStack)

[Commit History](https://github.com/SnowBall-Bqiu/QuillStack/commits/main)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=SnowBall-Bqiu/QuillStack)](https://github.com/SnowBall-Bqiu/QuillStack/graphs/contributors)


> 特别说明：编译之后（out目录下）以及您编写的博文（content目录下）的所有文件的所有权归您所有，您可以将其代码可见性随意设置为私有。使用此项目请务必保留页脚的项目地址以及名称。

> Special Note: All files in the "out" directory after compilation, as well as the blog posts you wrote in the content directory, are owned by you. You can freely set their code visibility to private. When using this project, be sure to retain the project address and name in the footer.

---

## 🛠️ Tech Stack

| Technology | Description |
|------------|-------------|
| [Next.js 15](https://nextjs.org) | React framework with App Router |
| [Tailwind CSS](https://tailwindcss.com) | Utility-first CSS framework |
| [TypeScript](https://www.typescriptlang.org) | Type-safe JavaScript |
| [shadcn/ui](https://ui.shadcn.com) | Beautiful UI components (based on Radix UI) |
| [@vercel/og](https://vercel.com/og) | Open Graph image generation |
| [marked](https://marked.js.org) | Markdown parser |
| [date-fns](https://date-fns.org) | Date utility library |

---

## ✨ Features

- 📱 **Responsive Design** - Mobile-first, works on all devices
- 🌙 **Dark/Light Theme** - Automatic theme switching with `next-themes`
- 🔍 **SEO Optimized** - JSON-LD, Open Graph, Twitter Cards, configurable sitemap generation
- 🖼️ **Auto OG Images** - Automatically generated social sharing cards
- 📚 **Table of Contents** - Automatically extracts Markdown headings into an article sidebar
- ⬆️ **Back to Top Button** - Floating scroll-to-top button with configurable display threshold
- 🧭 **Nested Navigation** - Header navigation supports grouped menu items
- **Reading** includes exact and fuzzy text search, a mobile table of contents, line spacing, font size, high contrast, code line numbers and code themes.
- **Publishing** supports math, audio, video, series navigation, individual and collected EPUBs, and browser printing to PDF.
- **Presentation** includes three site layouts and templates for articles, docs and product pages.
- **Optional services** include GitHub comments, friend requests through Issues, CMS views and likes, a newsletter link and opt-in analytics.
- 📄 **Markdown Support** - Full Markdown syntax with code highlighting
- 🎬 **Bilibili Video Embed** - Embed Bilibili videos in articles with customizable player size
- 📑 **Category System** - Organize articles by categories
- 📊 **Pagination** - Configurable posts per page

---

## Quick Start

Static, ISR and CMS readers support optional [Umami analytics](docs/umami.md). Set `readerServices.umamiWebsiteId` for Cloud, or add `umamiScriptUrl` for a self-hosted tracker. The CMS accepts the tracking snippet in the website ID field. Readers must opt in before the tracker loads. Keep API keys out of public settings.

Use Node.js 22.12 or a newer 22.x release. The default build produces a standalone `out/` folder. `npm run build:incremental` reuses verified output when inputs and publication status are unchanged. An optional [ISR mode](docs/roadmap-guide.md#服务端按需更新) runs on a Node server.

```bash
# Install dependencies
npm ci

# Validate YAML content configuration
npm run validate:config

# Development mode
npm run dev

# Build production version
npm run build

# Preview the static output
npm run start
```

---

## Configuration Guide

### Site Configuration (`content/settings.yaml`)

> The site uses `content/settings.yaml`, `content/sitedoc.yaml` and `content/friends.yaml`. See the [conversion guide](docs/roadmap-guide.md#多数据源) to build a separate static project from a public JSON snapshot or the CMS API.

Run `npm run validate:config` to validate all three files. Invalid known fields stop development and production builds with the configuration file and field path; unknown custom fields are preserved.

The main configuration file for the site, containing the following sections:

#### Basic Information

| Field | Description | Example |
| ----------------- | ------------------- | --------------------------------- |
| `siteTitle` | Website Title | `"My Blog"` |
| `siteDescription` | Website Description (for SEO) | `"My Blog is a personal blog..."` |

#### Header Information (`header`)

| Field | Description | Example |
| -------------- | ------------ | ---------------------------------- |
| `title` | Blogger Name | `"Your Name"` |
| `bio` | Personal Bio | `"I'm a software engineer..."` |
| `avatarUrl` | Avatar URL | `"https://example.com/avatar.jpg"` |
| `avatarHint` | Avatar alt / image hint text | `"Portrait of the author"` |
| `heroImageUrl` | Homepage banner image | `"https://example.com/hero.jpg"` |
| `heroImageHint` | Banner alt / image hint text | `"Coding workspace"` |

#### Author Information (`author`)

| Field | Description |
| ----------- | -------- |
| `name` | Author Name |
| `avatarUrl` | Author Avatar |
| `avatarHint` | Author avatar alt / image hint text |

#### Pagination Settings (`pagination`)

| Field | Description | Default Value |
| -------------- | -------------- | ------ |
| `postsPerPage` | Number of posts per page | `10` |

#### Back to Top Settings (`backToTop`)

| Field | Description | Default Value |
| -------------- | -------------- | ------ |
| `showAfter` | Scroll distance in pixels before the floating back-to-top button appears | `400` |

#### Navigation Menu (`navigation`)

```yaml
navigation:
  - id: "1"
    label: "Home"
    href: "/"
  - id: "2"
    label: "Resources"
    items:
      - id: "2-1"
        label: "All Categories"
        href: "/category"
      - id: "2-2"
        label: "Friends"
        href: "/friends"
```

| Field | Description |
| ------- | ------------------------ |
| `id` | Navigation item identifier |
| `label` | Display text |
| `href` | Link target for a direct navigation item |
| `items` | Nested child navigation items for grouped menus |

> ⚠️ Each navigation item must provide either `href` or `items`.

#### Category Configuration (`categories`)

```yaml
categories:
  - id: "tech"
    name: "Technology"
    color: "#3b82f6"
  - id: "server"
    name: "Server"
    color: "#8b5cf6"
  - id: "thoughts"
    name: "Essays"
    color: "#f97316"
```

| Field | Description |
| ------- | ------------------------ |
| `id` | Category identifier (for article association) |
| `name` | Category display name |
| `color` | Category color (hexadecimal) |

#### Footer Configuration (`footer`)

For a static site, edit `footer` in `content/settings.yaml`. In the CMS, open **站点设置 → 页脚设置** (Site settings → Footer), preview your changes, then select **保存设置** (Save settings). The built-in RSS feed switch is under **站点设置 → 文章与订阅** (Site settings → Articles and feeds) and corresponds to `seo.rss.enabled`.

```yaml
footer:
  enabled: true
  showHalo: true
  text: "© 2025 My Blog. All rights reserved."
  brandName: "My Blog"
  brandHref: "/"
  brandDescription: "A lightweight blog built with Next.js."
  logoIcon: "https://example.com/logo.svg"
  madeIn: "Open Source"
  showRss: true
  rssLabel: "Subscribe via RSS"
  rssHref: ""
  socialLinks:
    - id: "social-1"
      label: "GitHub"
      href: "https://github.com/example"
  linkSections:
    - id: "section-1"
      title: "Resources"
      links:
        - id: "link-1-1"
          label: "Docs"
          href: "https://nextjs.org/docs"
  legalLinks:
    - id: "quillstack"
      label: "Powered by QuillStack"
      href: "https://github.com/SnowBall-Bqiu/QuillStack"
    - id: "legal-1"
      label: "AGPL-3.0"
      href: "https://www.gnu.org/licenses/agpl-3.0.html"
```

| Field | Description |
| ------- | ------------------------ |
| `enabled` | Show the footer. Defaults to `true` |
| `showHalo` | Show the background glow. Defaults to `true` |
| `text` | Footer copyright text |
| `brandName` | Footer brand name |
| `brandHref` | Brand link. Defaults to `/`. Set to `""` to remove the link |
| `brandDescription` | Short footer brand description |
| `logoIcon` | Use `Code` (default), `Feather`, `Anchor`, an image path beginning with `/`, or an HTTP(S) image URL. Set to `""` to hide the icon |
| `madeIn` | Additional text below the copyright line |
| `showRss` | Show the footer RSS link. Defaults to `true` |
| `rssLabel` | Tooltip and accessible name for the RSS icon. Defaults to `订阅 RSS` |
| `rssHref` | Leave blank to follow the built-in feed setting. An external feed URL works even when the built-in feed is off |
| `socialLinks` | Social links. Long labels wrap automatically |
| `linkSections` | Each group has an `id`, a `title`, and a `links` array. Use `title: ""` for a group without a heading |
| `legalLinks` | Project attribution and license links. Keep the QuillStack name and project URL |

Each link has an `id`, a `label`, and an `href`. Use a site path, a relative path, a `#` fragment, a `?` query, HTTP(S), `mailto`, or `tel`. Avoid other schemes, URLs starting with `//`, and backslashes. Links with a blank label or address are hidden.

#### Theme Configuration (`theme`)

| Field | Description | Example |
| -------------- | -------- | ----------------- |
| `bodyFont` | Body font | `"PT Sans"` |
| `headlineFont` | Headline font | `"Space Grotesk"` |

#### SEO Configuration (`seo`)

| Field | Description |
| --------------- | -------------- |
| `siteUrl` | Required HTTP(S) origin, e.g. `https://blog.example.com`. The site runs at the domain root. |
| `ogImageGenerationLimit` | Static builds only. Maximum number of dedicated article images to build. |
| `ogImageCacheLimit` | CMS only. Maximum number of rendered cards kept in memory per instance. Set to `0` to generate without retaining cards. |
| `fallbackOgImage` | Fallback share image URL when generated/local cover is unavailable |
| `keywords` | SEO keywords array |
| `twitterHandle` | Twitter handle |

#### Article Route Configuration (`articleRoutes`)

The canonical `/posts/{slug}` route is always enabled. The three aliases below are disabled by default and can be enabled independently in `content/settings.yaml`:

```yaml
articleRoutes:
  postsId: false
  postSlug: false
  postId: false
```

| Field | Controlled URL | Default |
| --------------- | -------------- | -------------- |
| `postsId` | `/posts/{id}` | `false` |
| `postSlug` | `/post/{slug}` | `false` |
| `postId` | `/post/{id}` | `false` |

#### Sitemap Configuration (`sitemap`)

Use this block to control whether `sitemap.xml` is generated automatically during each build.

```yaml
sitemap:
  enabled: true
  changefreq: "weekly"
  priority: 0.7
```

| Field | Optional Values / Range | Description |
| --------------- | -------------- | -------------- |
| `enabled` | `true` / `false` | Whether to generate `sitemap.xml` automatically during `npm run build` |
| `changefreq` | `always`, `hourly`, `daily`, `weekly`, `monthly`, `yearly`, `never` | Default `<changefreq>` value written for category pages, friends page, and article pages. It indicates the suggested update frequency for search engines. |
| `priority` | `0.0` - `1.0` | Default `<priority>` value used for article pages. Higher values mean relatively more important pages within the same site. |

Notes:

- The script reads `content/settings.yaml` on every build.
- If `enabled` is `false`, sitemap generation is skipped.
- The generated file is written to `out/sitemap.xml` and also synced to `public/sitemap.xml`.
- Set `seo.siteUrl` to the production origin before building, even with the sitemap disabled. The RSS feed and canonical URLs also use this setting. Paths, credentials, query strings and fragments are rejected.
- `changefreq` optional values:
  - `always`: the page may change on nearly every visit
  - `hourly`: the page is typically updated every hour
  - `daily`: the page is typically updated every day
  - `weekly`: the page is typically updated every week
  - `monthly`: the page is typically updated every month
  - `yearly`: the page is typically updated every year
  - `never`: the page is usually not expected to change for a long time

#### OG Image Configuration (`ogImage`)


Style configuration for generating social media sharing cards.

---

## Article Management Tutorial

### Article Structure

Blog articles consist of two parts:

1. **Article Metadata**: `articles` array in `content/sitedoc.yaml`
2. **Article Content**: `.md` files in `content/posts/` directory

### Adding a New Article

#### Step 1: Create Markdown File

Create a new `.md` file in `content/posts/` directory, e.g., `10.md`:

```markdown
## My First Article

Here is the article content, supporting full Markdown syntax.

### Subheading

- List item 1
- List item 2

**Bold** and *italic* text.

\`\`\`javascript
// Code block
console.log("Hello World");
\`\`\`
```

If your code is really~~long, the rendered article's code block will automatically show a small horizontal scrollbar, allowing you to swipe left and right to view the complete code, like this:

```markdown
This is a super duper long code block\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/\O/
```

#### Step 2: Register Article Metadata

Add to the `articles` array in `content/sitedoc.yaml`:

```yaml
articles:
  - id: "10"
    slug: "my-first-post"
    title: "My First Article"
    contentPath: "10.md"
    publishedAt: "2024-08-10T12:00:00.000Z"
    excerpt: "This is the article summary, displayed in the article list."
    imageUrl: "https://images.unsplash.com/photo-xxx"
    imageHint: "Description of image content"
    categoryId: "tech"
```

#### Field Descriptions

| Field | Required | Description |
| ------------- | ---- | -------------------------------------- |
| `id` | ✅ | Unique article identifier starting with a letter or number and using only letters, numbers, dots, hyphens, underscores, or tildes |
| `slug` | ✅ | URL path identifier with the same character rules as `id`, e.g., `my-first-post` |
| `title` | ✅ | Article title |
| `contentPath` | ✅ | Markdown path relative to `content/posts/`, or project-relative when it starts with `content/`; Unicode filenames are supported |
| `publishedAt` | ✅ | Publication time (ISO 8601 format) |
| `excerpt` | ✅ | Article summary (displayed in list page) |
| `imageUrl` | ⬜ | Cover image URL or root-relative path |
| `imageHint` | ⬜ | Image description (for accessibility) |
| `categoryId` | ⬜ | Category ID, corresponding to categories in `settings.yaml` |
| `updatedAt` | ⬜ | Last update time (ISO 8601 format) |
| `tags` | ⬜ | Article tag array; defaults to an empty array |

> ⚠️ Omit optional fields when they are unused. Do not assign empty values to URL or date fields, because configuration validation will reject them.

#### Article Access URLs

Each article is available through the following paths:

- Canonical URL: `/posts/{slug}`
- Optional aliases: `/posts/{id}`, `/post/{id}`, `/post/{slug}`

All three aliases are disabled by default and can be enabled independently through `articleRoutes` in `settings.yaml`. Enabled aliases render the same article but keep `/posts/{slug}` as their canonical, Open Graph, structured-data, sitemap, and RSS URL. IDs and slugs cannot end with a dot or use Windows reserved device names, and must remain unique after Unicode normalization and case folding; an article may use the exact same value for its own `id` and `slug`.

### Article Sorting

Articles are sorted in descending order by `publishedAt` time, with the newest articles displayed first.

### Deleting Articles

1. Remove the corresponding entry from the `articles` array in `sitedoc.yaml`
2. (Optional) Delete the corresponding `.md` file

### Modifying Articles

1. Directly edit the corresponding `.md` file to modify content
2. To modify title, summary, etc., edit the corresponding entry in `sitedoc.yaml`

---

## Bilibili Video Embed

The project supports embedding Bilibili videos in Markdown articles using a custom syntax similar to image syntax.

### Usage

```markdown
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7 =500x281)
```

### Size Parameters

- Add a space after the URL, then input `=widthxheight` to specify the player size
- Example: `=500x281` means width 500 pixels, height 281 pixels
- If no size is specified, the default size is 800×450 pixels

### Supported URL Formats

- `https://www.bilibili.com/video/BVxxxxxx`
- `https://bilibili.com/video/BVxxxxxx`

### Examples

```markdown
<!-- Custom size -->
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7 =500x281)

<!-- Default size -->
@[bilibili](https://www.bilibili.com/video/BV1GJ411x7h7)
```

---

## Directory Structure

```
QuillStack/
├── content/
│   ├── settings.yaml    # Site configuration
│   ├── sitedoc.yaml     # Article metadata
│   ├── friends.yaml     # Friends links configuration
│   └── posts/           # Markdown articles directory
│       ├── 1.md
│       ├── 2.md
│       └── ...
├── src/
│   ├── app/             # Next.js App Router pages
│   │   ├── (site)/      # Main site pages
│   │   │   ├── posts/   # Article pages
│   │   │   ├── category/# Category pages
│   │   │   └── friends/ # Friends page
│   │   └── api/         # API routes (if any)
│   ├── components/      # React components
│   │   ├── site/        # Site-specific components
│   │   ├── ui/          # shadcn/ui components
│   │   └── seo/         # SEO components
│   ├── hooks/           # Custom React hooks
│   └── lib/             # Utility functions and types
├── scripts/
│   └── generate-og.tsx  # OG image generation script
├── public/              # Static assets
└── package.json
```

---

## Friends Links

The project includes a friends links system configured in [`content/friends.yaml`](content/friends.yaml).

### Configuration

```yaml
description: "Friends description"
applyInfo:
  title: "Apply for friendship"
  description: "How to apply..."
  email: "your@email.com"
  agreement: "Agreement text"
links:
  - id: "friend-id"
    name: "Friend Name"
    description: "Friend description"
    avatar: "https://example.com/avatar.png"
    url: "https://example.com"
    tags:
      - "Tag1"
      - "Tag2"
```

### Adding a Friend

1. Edit [`content/friends.yaml`](content/friends.yaml)
2. Add a new object to the `links` array
3. Save the file - the friends page will update automatically

---

## OG Image Generation

Copy a public page URL directly from the address bar. The CMS includes Open Graph and Twitter Card tags in the first HTML response and renders a 1200×630 JPEG on demand for every published article. Set the public site URL to a domain that social platforms can reach. Older configurations use `seo.ogImageGenerationLimit` as the cache size until `seo.ogImageCacheLimit` is saved.

The static edition generates Open Graph images at build time. To regenerate them manually, run the following command.

```bash
# Generate OG images
npm run build:og
```

### Configuration

OG image settings are in `content/settings.yaml` under the `ogImage` section:

```yaml
ogImage:
  slogan: "Your Slogan"
  primaryColor: "#3b82f6"
  backgroundColor: "#0f172a"
  gradientEndColor: "#1e293b"
  textColor: "#f8fafc"
  secondaryTextColor: "#94a3b8"
  tertiaryTextColor: "#64748b"
```

---

## Deployment

### Vercel (Recommended)

1. Fork GitHub repository
2. Go to [Vercel](https://vercel.com) and import the repository
3. Vercel will automatically detect Next.js and configure the build settings
4. Click Deploy

### Netlify

1. Fork GitHub repository
2. Go to [Netlify](https://netlify.com) and import the repository
3. Build command: `npm run build`
4. Publish directory: `out`
5. Click Deploy

---

## Notes

1. Restart the development server after modifying configuration
2. When set, `categoryId` must match the category `id` in `settings.yaml`
3. Images are recommended to use CDN links, avoid putting large images in the repository
4. Publication time format: `YYYY-MM-DDTHH:mm:ss.sssZ`
5. The development server runs on port 9002: `npm run dev`

---

## License

[AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html) - See [LICENSE](LICENSE) file for details.

> **Note**: This project is licensed under AGPL-3.0. If you use this project to provide network services, you must open-source your modifications under the same license.
> **Special Note**: All files in the out directory after compilation, as well as the blog posts you wrote in the content directory, are owned by you. You can freely set their code visibility to private. When using this project, be sure to retain the project address and name in the footer.

---

## Treat me to a bowl of lamian

| 微信（wechat） | <img src="https://github.com/user-attachments/assets/29c0f96f-4d85-4f99-9dee-23cde279fdd1" alt="mm_reward_qrcode_1772603144418" style="zoom: 33%;" /> |
| -------------- | ------------------------------------------------------------ |

