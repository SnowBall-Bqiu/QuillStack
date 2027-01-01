# QuillStack 功能与配置指南

保留现有内容时，可以先在副本中完成构建、预览和验收。新功能没有要求重写现有 YAML。初次升级 CMS 时按[升级和检查](deployment.md#升级和检查)备份数据库、媒体和对象存储，使用同一版 API、前台、后台与工程模板。

## 选用适合站点的运行方式

| 使用场景 | 启动与发布 | 内容何时更新 |
| --- | --- | --- |
| 纯静态博客 | `npm ci` → `npm run build` → `npm start`。将 `out/` 的内容部署到域名根目录。 | 构建按同一个时间点筛选公开内容。新增、到期、撤稿后重建并替换静态文件。 |
| 本地文件加 Next.js 服务 | `npm run build:isr` → `npm run start:isr -- --hostname 127.0.0.1 --port 9002`。 | 详情页按需生成和再验证，搜索、RSS 和站点地图在请求时检查公开范围。 |
| 有站主后台和互动的站点 | 按[部署指南](deployment.md)配置数据库并启动 CMS。站主使用 `/admin/`。 | 由 Rust API 读取当前的数据库版本与发布时间，无需为每次发文重新打包前端。 |

建议使用 Node.js 22.12 及以上的 22.x 版本和锁文件。纯静态站可以独立使用。按需选用的账户、跨设备计数、发信和第三方评论分别需要对应的在线服务。这里的设置示例只列出要合入的字段，请保留现有站名、菜单、字体、密钥和未提到的其他设置。机密值仅放在服务端配置中。

## 阅读、搜索和导出

- 用文章页的「阅读设置」或顶部主题菜单，调整字号 14–26、行距 1.4–2.5、强调色、护眼暖色、高对比度、行号与代码配色。代码可用经典、独立的白昼或夜幕，也可跟随站点的明暗设置。移动端目录默认从底部弹出，可改为左侧展开。选择标题会移动焦点，Esc 收起面板。
- 首页和列表可继续使用已配置的置顶、精选、最近更新、分类和标签。文章显示相关内容、前后篇以及已公开的同系列导航。系列至少有两篇公开文章时出现。`seriesOrder` 使用 1 到 1000000 的整数，无编号的排在后面。
- 全文搜索对标题、摘要、正文、标签与 slug 先按原有包含关系排序。没有直接命中时，对至少 3 个字符且不超过 32 个 UTF-16 单元的词尝试 [Fuse.js 近似匹配](https://www.fusejs.io/api/options.html)。手动选择「尝试模糊搜索」会把近似结果加到直接结果后，选择「只看精确匹配」可以关闭容错。地址可用 `/search?q=QuillStak&match=fuzzy` 或 `match=exact`，按日期排序加 `sort=date`。CMS 精确检索继续走文章接口，容错检索按页下载公开文本，每次 25 篇。大站点首次容错检索可能产生多次请求。近似匹配组件或 CMS 分页索引不可用时，保留已得到的精确结果。在页面点「重试近似匹配」会刷新当前地址。静态基础索引不可用时可单独重试读取。禁用脚本时可以直接浏览归档、分类和标签。
- 按[读者语言和离线阅读](reader-languages.md)配置中文、英文和译文配对。文章页可导出单篇，归档页勾选多篇可排序、取消并合订。站主可跨后台列表页选择，导出的非公开内容需自行保管。PDF 通过浏览器打印窗口保存。EPUB 下载由浏览器完成，不向第三方上传正文。
- 合订本最多同时读取 3 篇正文。图片最多尝试 48 个不同地址，合计不超过 24 MiB，图片阶段最多等 10 秒。支持可读取的 PNG、JPEG、GIF。无法内嵌的图片保留链接并提示数量。多媒体文件和远程资源没有打进书内，生成的新播放器有原文件链接。公式在电子书中保留 TeX 原文。静态合订需要在 HTTP(S) 站点中使用，单独双击本地 HTML 时浏览器可能禁止取回其他页面。

## 写作与发布状态

使用 `npm run preview:draft -- <ID 或 slug>` 预览单篇文章。独立页加 `--page`，例如 `npm run preview:draft -- about-me --page`。默认仅监听本机的 9010 端口，`--port 0` 自动选端口。加 `--stdout` 只输出 HTML，不启动服务器。预览可读草稿和未到期的文章，避免对外分享。

在 CMS 编辑器中，保存修订会把修改留在未发布副本。发布、定时、撤稿和删除仍走已有的版本核对。直接使用本地 YAML 时，在 `content/sitedoc.yaml` 的原条目上设置 `draft`、`status`、`publishedAt`。任意草稿标志都会阻止公开，时间在未来时也不会公开。

```sh
npm run post:status -- my-slug draft --dry-run
npm run post:status -- my-slug scheduled --at 2030-05-01T09:00:00+08:00 --dry-run
npm run post:status -- my-slug published --dry-run
npm run post:status -- about-us draft --page --dry-run
```

将示例标识换成 ID 或 slug。检查输出后去掉 `--dry-run` 才会写入清单。默认针对文章，独立页面加 `--page`。`published` 默认保留已经过去的时间，将未来时间提前到现在，显式传入 `--at` 时必须包含时区。写入前检查正文、已有清单和并发修改，以同目录临时文件替换。仍建议对变更做版本管理。`new:post` 与 `post:status` 共用清单写入锁。遇到锁冲突或文件已更新的提示，请先检查其他编辑是否完成，再重试。手工修改 YAML 的外部程序不使用这把锁。

`npm run publish:site` 生成并校验可发布的静态文件，不执行远程上传。`npm run publish:site -- --incremental` 与 `npm run build:incremental` 都会对比输入、公开集合及输出文件的内容摘要。命中时复用完整 `out/`。文件变化、定时文章到期、缺页或产物损坏时走完整构建。缓存记在 `_qs/static-build.json`，不写入正文或密钥。远程头像或字体内容变化不会自行改变本地摘要，可强制完整构建并更换 `QS_OG_CACHE_KEY`。断网或希望构建可重复时设 `QS_OFFLINE_OG=1`。

## 主题、页面和 Markdown

CMS 在「站点设置 → 站点外观」切换布局，编辑器「发布设置」中选择页面模板。静态站在已有的 `settings.yaml` 的 `theme` 块中加入布局设置，在 `sitedoc.yaml` 对应文章或独立页条目中单独设置 `pageTemplate`。

```yaml
theme:
  bodyFont: "PT Sans"
  headlineFont: "Space Grotesk"
  layout: journal
  readingWidth: 760
  cardGap: 20
  cardRadius: 12
  primaryColor: "#315B74"
```

- `layout` 支持 `classic` 经典、`journal` 杂志、`compact` 紧凑。`readingWidth` 范围为 560–1120，`cardGap` 为 8–48，`cardRadius` 为 0–28，均为整数像素。`pageTemplate` 可选 `article`、`docs`、`product`，分别为经典正文、桌面左侧目录和图文介绍。默认沿用经典布局和文章模板。
- 可在后台导出主题 JSON。文件具有 `"format": "quillstack-theme"`、`"version": 1` 和扁平化的布局与字体字段。导入先校验和预览，点击保存设置才持久化。主题包只携带布局、尺寸、字体和主色，保留站点标识、四季配置与原有内容。省略的可选主色和尺寸会恢复站点默认。代码、任意 CSS 和额外字段不在主题包协议内。导入过程中如修改布局、调整主题或重新选择文件，旧文件读取完成后不会覆盖新选择。

音视频各自独占一个段落。可以点编辑器工具栏后粘贴地址，或者在媒体库中选取文件。以下地址仅示意。

```md
@[audio](/files/intro.wav "节目介绍")

@[video](/uploads/walkthrough.mp4 "页面演示")

正文可用 $x^2+1$ 或 \( a+b \)。

$$
\frac{a}{b}=\sqrt{2}
$$
```

- 支持网站根路径和 HTTP(S) 媒体地址，文件名中的空格、括号需要 URL 编码。原 B 站语法保留。视频默认不自动播放。静态阅读页会在整页加载或首次操作时接上视频源，禁用脚本仍可打开文件链接。播放器能否播放取决于文件容器、编解码器和浏览器。CMS 公开接口支持单段字节范围读取。较大文件仍需留意服务端内存，当前会先读取整个文件。
- 正文和实时预览使用同一套 Markdown 扩展。公式由 [KaTeX](https://katex.org/docs/options) 按需生成 MathML，禁用受信任命令，解析失败保留公式原文。行内数字、货币等有歧义时使用 `\( … \)`。静态正文和草稿预览在 [Marked](https://marked.js.org/) 渲染后使用 [sanitize-html](https://github.com/apostrophecms/sanitize-html) 白名单，CMS 读者和编辑器使用 DOMPurify。手写脚本、事件、表单、任意 iframe 和多数自定义内联样式会被过滤。原始 Markdown 保持不变。升级带有自定义 HTML 的站点时，先预览特殊组件。
- 开发者可在 [markdown-plugins.ts](../src/lib/markdown-plugins.ts) 中注册可信的 `siteMarkdownPlugins`，重新构建两端。插件使用唯一的小写名称，可提供 Marked 扩展或返回已转义 HTML 的 `highlight` 函数。高亮函数返回 `undefined` 表示交给下一个处理器。`createMarkdownRenderer` 也可按需组合 `builtinPlugins`。类型和常用工具集中在 [public-api.ts](../src/lib/public-api.ts)。Node 写操作单独从 `src/lib/actions.ts` 导入。CMS 管理端的[插件系统](plugins.md)继续单独管理权限和生命周期。

## 读者服务

静态站编辑 `content/settings.yaml` 的 `readerServices`。CMS 在「站点设置 → 文章与订阅」中管理这些字段。标有静态版的项目也会随 CMS 工程包带到静态站。所有字段都会出现在公开页面或响应中，禁止写入管理令牌、邮箱密码、私钥和个人退订地址。

```yaml
readerServices:
  comments: "off"
  friendIssues: false
  activity: false
  monitor: "off"
```

这是一份关闭可选服务的示例。省略整个配置时，静态站不会自行连接第三方评论、互动或分析服务。CMS 继续使用原有的本地互动、审核和订阅流程，首页默认显示有数据的互动摘要。评论与友链共用仓库地址。如果关掉一项后地址仍供另一项使用，请继续填写正确的仓库。关闭功能时隐藏的无效临时输入不会抹掉此前保存的有效值。

### GitHub 评论

1. 在公开仓库安装对应 GitHub 应用，按 [Giscus 配置页](https://giscus.app/) 启用 Discussions，或按 [Utterances 配置页](https://utteranc.es/) 启用 Issues。
2. 在 `readerServices` 设置 `repository: owner/repo`，`comments` 取 `giscus` 或 `utterances`。前者还需填写配置页提供的 `repoId`、`category` 和 `categoryId`，对应 `data-repo-id`、`data-category` 和 `data-category-id`。
3. 重新生成静态站。读者点击「加载评论」后才连接服务，当前标签页记住选择。服务不可用时可重试或转到 GitHub。评论主题键为 `QuillStack article/内容ID` 或 `QuillStack page/内容ID`，别名和更换 slug 都复用同一主题。请勿把旧 ID 重新分配给其他文章。
4. CMS 在线版继续使用自己的读者与审核系统。第三方讨论不会自动同步到 CMS 数据库或首页最新评论。

### 阅读、点赞与首页互动

`communityUrl` 设为拥有同一批内容和相同 ID、slug 的 CMS 公开根地址，例如 `https://community.example.org`。该地址应同时提供读者页面与 `/api/`，本机可用 HTTP 回环地址。若独立静态站位于另一个域名，可将其来源加入 `CMS_ALLOWED_ORIGINS`，仅开放匿名互动接口。静态读者以匿名方式连接，使用随机访客标识去重。站点要求登录或人机验证时请在 CMS 端完成。阅读数和喜欢计数由互动策略控制，独立于 Umami、GA 与性能监控开关。配置前请向读者说明访客标识和互动请求的用途。

`activity: false` 可关闭首页侧栏。提供 CMS 接口时，首页读取 `GET /api/community/activity`。只使用文件时可以显式设置 `activity: true`，在 `content/reader-activity.json` 中维护公开摘要，重新构建。两种方式分别取热度、时间前五。热度按阅读数加点赞数的 3 倍和已审核评论数的 2 倍计算。示例中的 slug 请换成实际公开文章。文件模式不会自动增长计数，请只录入可公开的评论摘要。

```json
{
  "popular": [{ "slug": "my-post", "views": 42, "likes": 5, "comments": 1 }],
  "recent": [
    {
      "id": "c1", "slug": "my-post", "author": "访客",
      "body": "谢谢分享", "createdAt": "2026-12-30T09:00:00Z", "status": "approved"
    }
  ]
}
```

### 订阅

静态站提供 RSS。`newsletterUrl` 可指向已启用邮件的 CMS `https://community.example.org/account`，或已对接本站 RSS 的订阅页。只填写公开 HTTPS 地址，不带查询串、片段或凭据。设置此字段只增加页脚入口。发信需要按[邮件订阅说明](community.md#新文章邮件订阅)配置发件端、确认和退订流程。CMS 只会处理其自身可见的公开发文，若只更新静态文件，应选择以该站 RSS 为来源的服务。

### 统计、错误与加载性能

- [Umami 配置与验收](umami.md)适用于静态、ISR 和 CMS 读者端。支持 Cloud、自托管和同源代理，可与 GA4 和性能监控同时启用。默认关闭，读者同意后才加载脚本。

- `analyticsId` 可填 GA4 公开衡量 ID，格式如 `G-XXXXXXXXXX`。在读者同意前不加载 Google 脚本。站点主动上报的页面浏览跳过带查询、片段的地址及账号和后台页面。请按 [Google 页面浏览配置](https://developers.google.com/analytics/devguides/collection/ga4/views) 核对数据流的增强型衡量设置，关闭重复的历史记录页面浏览和无关自动事件，检查[数据隐私选项](https://developers.google.com/tag-platform/security/guides/privacy)。不要把敏感数据写进公开路径。
- `monitor: local` 只在当前浏览器页面内存记录最近 64 个样本，可在阅读设置查看最近的 12 条。`monitor: report` 需另设同源 `reportPath` 并经过读者同意。可在阅读设置撤回同意，DNT 和 GPC 会阻止远程上报。已发送的数据无法通过撤回自动删除。
- 默认的 CMS 接收路径为 `/api/metrics`，必须同时启用 `monitor: report` 与 `reportPath: /api/metrics`。使用独立域名或纯静态托管时，须将本域该路径代理到接收服务，或接入自己的同源处理器。GitHub Pages 只有静态托管能力，可改用本地记录。
- 样本只有页面类型、指标名和数字，包含加载时间、首字节、最大内容绘制、布局偏移、较慢交互和错误分类。不同浏览器能提供的指标不同。不上报完整地址、搜索词、错误原文或堆栈。CMS 按进程在内存保留最近 256 个样本，重启清空，多实例各自记录。「近期性能与错误」展开时每 10 秒刷新。样本来自浏览器，适合发现趋势，无法替代服务端日志和准确计费。

## 友链申请和部署

- 启用 GitHub 申请入口时，设置 `readerServices.repository` 和 `friendIssues: true`。申请仓库需包含[表单](../.github/ISSUE_TEMPLATE/friend-link.yml)、[工作流](../.github/workflows/friend-requests.yml)、脚本与友链配置。原有邮件入口与 CMS 站内审核可以继续使用。
- 在申请仓库设置变量 `QS_FRIEND_REVIEW=true`。`QS_FRIEND_DOMAINS` 用逗号或空白分隔信任的完整主机名，网站和头像域名都需要命中。表单标题以 `[友链]` 开头，四项按顺序各填一行。未命中的域名由维护者核实后添加 `friend-approved` 标签。修改申请后需要重新核实，不能沿用旧标签自动批准。
- 自动检查格式、HTTPS 地址、字段长度和域名重复，不主动访问申请网址。通过后由机器人提出只改 `content/friends.yaml` 的 PR，无自动合并。仓库需允许 Actions 建立 PR，并授予该工作流读 Issues、写内容和 PR 的权限。脚本通过 [GitHub 引用 API](https://docs.github.com/en/rest/git/refs) 管理独立分支，冲突时保留已有内容。机器人创建的 PR 请人工复查实际差异。
- [验证流程](../.github/workflows/verify.yml) 用于主分支推送和拉取请求。需要部署到 GitHub Pages 时，按 [Pages 工作流说明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) 选择 GitHub Actions 并配置根域名。核对 `seo.siteUrl` 后，设置仓库变量 `QS_DEPLOY_PAGES=true`。仅 `main` 推送或在 `main` 手动触发[部署流程](../.github/workflows/pages.yml)，通过检查与静态构建后上传 `out/`。拒绝子目录部署和站点地址不符的情况。未设置变量时不发布。纯静态的定时文章需到点再触发一次构建。

## 服务端按需更新

完整仓库可在不影响默认静态导出的情况下启用 [Next.js ISR](https://nextjs.org/docs/15/app/guides/incremental-static-regeneration)。

```sh
npm ci
npm run build:isr
npm run start:isr -- --hostname 127.0.0.1 --port 9002
```

- 在工程根目录运行，使用独立的 `.next-isr/`。保留依赖、配置、`content/`、`public/`、图标和可用的运行时缓存。运行时从磁盘读取 YAML 和正文。更新前在副本校验，整组文件一起切换，避免读到半更新的内容。应用代码和依赖变更仍要重新构建。
- 页面再验证间隔为 60 秒。到期后的请求触发再生成，第一次访问可能仍看到上一次的版本。新文章可在到点后按需访问。服务端会在详情页、兼容地址和文章分享图的缓存前检查公开范围，撤稿后新请求返回 404，缩放后的分享图也受检查。地址复用时新文章使用自己的缓存。全文索引、RSS、站点地图和文章分享图按当前可见内容提供，只有正文变动时搜索文本最多复用约 60 秒。首页、列表和邻接推荐可延迟到下一次再验证。浏览器已经下载的副本、预取内容和外层 CDN 缓存需另行处理。需要立即下架的内容应同步刷新这些缓存。
- `public/` 一直是公开目录。不要把私有文件放进去。静态导出与 ISR 只对内容路由做发布筛选。需要随文章撤回媒体访问权时，使用具备引用检查的 CMS 并配置相应的外部缓存策略。
- 支持 [Next Image](https://nextjs.org/docs/15/app/api-reference/components/image) 处理本地及配置允许的远程封面。允许的远程主机见 [next.config.ts](../next.config.ts)。其他远程资源保留原地址，普通静态站继续使用构建阶段的本地图片处理。
- `npm run test:isr` 在临时副本创建样本、启用回环端口并真实等待一次缓存再验证，覆盖文章、定时发布、撤稿、旧地址、独立页、分享图、图片缩放、搜索、RSS 与站点地图。该测试不需要改现有站点内容。

## 多数据源

在完整工程根目录运行，选择尚不存在的输出文件。下例中的 CMS 域名需换成本人有权读取的公开服务。

```sh
npm run source:convert -- --from local --output ./public-content.json
npm run source:convert -- --from json --input ./public-content.json --output ./reader-project.zip
npm run source:convert -- --from cms --input https://community.example.org --output ./cms-public.json
```

`.json` 输出是 `version: 1` 的公开内容快照，包含公开设置、友链、文章、独立页面与可选的关于页，正文放在条目的 `content` 字段。`.zip` 输出是可单独安装和构建的静态工程。解压到新目录后执行 `npm ci` 和 `npm run build`，然后用 `npm start` 在本机预览。该工程使用静态命令集，ISR、转换工具和 CMS 仍由完整仓库提供。

- 本地读取已有 YAML 与 Markdown。CMS 通过根地址的只读公开 API 读取，可使用后端所支持的 SQLite 或 MySQL。转换工具不直连数据库、不使用管理令牌。新版 CMS 还会核对快照版本，在转换过程中数据变动时终止。老版本只能提供逐篇字段检查。单个接口响应上限为 16 MiB。
- 转换只保留公开字段和已公开内容，重建安全的相对文件名。CMS 中已识别的本地媒体引用会调整为可访问来源的 URL。快照和转换包不复制媒体文件。需要媒体原件时使用站主的[完整工程导出与迁移](migration.md)，再核对媒体清单。公开快照、工程包和合订本都不能恢复数据库。
- 扩展其他来源时实现 [ContentSource](../src/lib/content-source.ts)，在 `createContentReader` 中提供设置、文档、正文和友链。返回的 `revision` 应随清单、配置及图片映射变化，`exportRevision` 还需涵盖正文、友链与关于页。不能保证一致版本时请省略缓存标记。正文缓存有文件版本和容量上限，文章索引在到期、时钟回退或版本变化时重新计算。

## 维护与自检

`npm run check` 依次检查 ESLint、工具配置格式、静态和 CMS 两套类型及前端脚本测试。仅需静态类型检查可用 `npm run typecheck:static`。`npm run hooks:install` 可在个人 Git 副本启用 Husky 和 lint-staged。`npm run verify:sources` 检查关键源码目录内的未跟踪文件。`npm run test:inventory` 生成测试清单，Rust 仍按[验收说明](acceptance.md)独立运行。

如需复查读者页面，先运行 `npm run build`、`npm start`，在另一个终端进入项目根目录。以下命令使用本次复测所用版本的 Playwright CLI 和独立的临时会话，需要电脑上有可用的浏览器。使用其他端口时，将第一条命令的 `about:blank` 换成对应的本机预览地址，例如 `http://127.0.0.1:9111/search-index.json`。

```sh
npx --yes --package @playwright/cli@0.1.25 playwright-cli -s=qs-verify open about:blank
npx --yes --package @playwright/cli@0.1.25 playwright-cli -s=qs-verify run-code --filename=scripts/verify-reader.browser.js
npx --yes --package @playwright/cli@0.1.25 playwright-cli -s=qs-verify close
```

[浏览器检查](../scripts/verify-reader.browser.js)默认访问 `http://127.0.0.1:9002`，仅允许本机预览的同源读取。先禁用脚本访问首页、归档、分类、搜索及首篇文章，再用两种宽度和四组脚本加载时间重复访问，核对 React 接管前后的正文节点与页面异常。空站略过单篇文章。检查结果中的 `direct` 和 `interactive` 分别是两种模式的访问次数。测试识别出页面错误时 CLI 会显示错误详情。

`npm run benchmark:data` 在本机生成 5000 篇内存样本并测量查询与缓存，结果适合比较相同环境下的代码路径。生产站点仍需根据实际内容、网络和缓存状态进行验证。详见[原计划验收](roadmap-completion-2026-12-31.md)与[后续复查和测试记录](recheck-2026-12-31.md)。
