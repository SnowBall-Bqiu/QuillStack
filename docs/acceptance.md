# QuillStack 双版本首版验收

2026 年 12 月 13 日在本地工作区完成。复测以仓库中的 `content/` 为只读基线。新增文章、独立页、读者、互动和插件数据只写入临时数据库。原有文章、配置与友链没有改写。

以下数字记录当时的验收。最新修复及复测见[逐项记录](project-fixes-2026-12-26.md)。新版本可用 `npm run test:inventory` 生成 `_qs/checks/tests.json`，其中前端用例实际执行，Rust 常规与独立用例按注册项列出。Rust 通过数请以各自运行日志为准。

## 结果

| 场景 | 实测结果 |
| --- | --- |
| 静态站 | `npm run build` 和 Docker 构建均通过。13 篇文章的 13 个主地址及 39 个别名返回正文，规范地址指向主链接。首页与第 2 页在不执行脚本时分别列出 10 和 3 篇，无重叠。 |
| CMS 独立构建和路由 | 构建前端时无需在线 API。Docker 启动后，按 slug 和 ID 分别验证 52 个地址对应的正文接口。新发中文文章无须更换前端即可打开，分享页有绝对图片地址。缺失资源和 API 返回 404。 |
| 移动阅读 | 在触控浏览器用菜单搜索 `nino-ai-chat`，打开结果、展开目录、定位标题、检查章节复制链接和主题持久化。静态站没有 CMS 请求，CMS 直访与刷新单篇均无需获取列表。复测后两端该文阅读时间均为 3 分钟。 |
| 站主后台 | 首次安装、空站、登录、文章列表与卡片、Markdown 写作与预览、修订、独立页、媒体、分类标签、站点配置、友链与迁移均有管理入口。窄屏检查全部十个主菜单页面，无横向溢出。 |
| 数据库 | SQLite 与 MySQL 8.4 分别验证工作区、文章发布与撤回、账号及互动、增量迁移、插件升级恢复和仓库实际样本往返。原始文章正文按字节核对。MySQL 专项分别使用独立临时空库。 |
| 迁移 | 原项目三份 YAML、13 篇文章、7 个分类、15 条友链。重复导入没有新增，文章 24 的 `design` 分类保留原值并提示。也验证了冲突选择、版本变化、未登记正文转草稿和分类映射。 |
| 完整工程 ZIP | 另用 14 篇文章、1 个公开独立页、1 个页面草稿、1 张本地图。导出排除了草稿，再次预检显示跳过 15 项，新增、更新和冲突均为 0。ZIP 在断网、使用 npm 缓存的全新 Node 22 容器编译成功，校验 56 个文章地址、中文文章、中文独立页、中文标签和 3 个 WebP 尺寸。零文章站点独立导出构建也通过。 |
| 互动 | 浏览器连接 Rust 服务验证四种注册方式、三种登录读者审核模式、访客必审、独立页覆盖和继承、点赞、回复及统计。普通读者无法进入后台。 |
| 人机验证 | 运行前端资源选择与配置测试，Rust 通过本地 HTTP 模拟接口验证 Cap、Turnstile、极验四代的成功、失败、过期和不可用处理。两种 Cap 资源来源均有覆盖。未使用真实供应商密钥签发生产挑战。 |
| 缓存 | 每种数据库均运行两个实例，连接 Redis 兼容服务 Valkey 9。两次断开和重连期间交叉更新站名、正文和图片，撤稿再发布。旧键仍在时不返回旧版本，恢复后有远端命中，关闭开关后内存占用计数归零。未单独运行 Redis 官方发行版。 |
| 插件 | 检验声明式扩展、挂件预览、iframe、后台操作、Wasm 子进程和发布事件。验证授权、停用、升级、回退、卸载、超时、异常退出及资源限制。另在非 root、只读根目录的 Linux 容器运行事件与工具示例。Windows 开发环境的进程限额与 Linux 有区别，见[运行规范](plugins.md)。 |

## 复查命令

在仓库根目录运行。预览测试和模拟人机验证服务需要本机回环网络。

```sh
npm ci
npm run verify:sources
npm run check
npm run build
npm run build -- --target=cms
npm run build:template
cargo fmt --manifest-path services/cms/Cargo.toml --check
cargo clippy --locked --manifest-path services/cms/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path services/cms/Cargo.toml
cargo test --locked --manifest-path services/cms/Cargo.toml tests::static_zod_checks_exported_legacy_configs -- --ignored --exact
npm run test:inventory
docker compose --profile static --profile cms build
```

首次验收时，前端及构建脚本测试 47 项通过。Rust 默认测试 16 项通过，另以专用环境运行静态 Zod 兼容性 1 项和 MySQL 6 项，合计 23 项。Rust 严格 Clippy 检查通过，Windows 本地增量缓存无法创建硬链接时改用复制。

使用 `cargo test --locked --manifest-path services/cms/Cargo.toml <测试名> -- --ignored --exact` 分别运行下列 MySQL 专项。每次都指向新的、允许丢弃的 `quillstack_test_` 前缀数据库。不要把全部测试并发指向同一个数据库。

| 测试 | 连接环境变量 |
| --- | --- |
| `tests::mysql_workspace` | `CMS_TEST_MYSQL_URL` |
| `tests::mysql_end_to_end` | `CMS_TEST_MYSQL_URL` |
| `tests::real_site_mysql` | `CMS_TEST_MYSQL_URL` |
| `community::tests::community_mysql` | `CMS_TEST_MYSQL_URL` |
| `community::tests::mysql_mail_subscription` | `CMS_TEST_MYSQL_URL` |
| `package::tests::migration_mysql` | `CMS_TEST_MYSQL_URL` |
| `plugins::tests::upgrade_and_restore_mysql` | `CMS_PLUGIN_TEST_MYSQL_URL` |

## 上线前

- 根据[部署指南](deployment.md)确定站点与 API 的公开地址，设置持久数据库，安装唯一站主。首装令牌具有完整权限，无须运维令牌的环境应在安装后移除。
- 使用[人机验证配置](community.md)在站点实际域名核对公钥、私钥、供应商可用性和 Cap 资源托管。验证场景默认关闭。
- 本机原站点部分外部图片与远程字体不可达。原始外链保留。分享图优先使用可用资源，失败时用系统字体。无字体容器使用图形卡片，仓库默认静态 Docker 构建包含中文字体。
- 按[迁移手册](migration.md)保管原始站点与数据库。静态发布包只包含公开内容，不含 CMS 的用户、互动、插件、草稿和私有配置。首版按约定未提供整站备份与恢复。

## 双版本复验

2026 年 12 月 26 日在独立 Compose 项目和临时数据库复测。[问题原始记录](parity-audit.md)保留了修复前的现象。

- **仓库与部署**　根目录使用 `docker-compose.yml`。两个 profile 均完成实际构建和启动。只允许静态构建所需文件进入上下文，排除数据库、Rust 构建缓存和本地临时目录。离线分享图使用固定摘要的 Debian 中文字体包。
- **数据与迁移**　[迁移手册](migration.md)列出七个范围。浏览器验证只导设置、全部跳过再改一项，保持页面不刷新继续编辑并导出，正式地址保持不变。已测空站、选择性导入、旧路径正文、规范化默认字段、范围变更及旧快照拒绝、媒体重名与缺失提示、无效导航及邮箱拦截。完整工程包包含静态源码与图标，原站 13 篇正文逐字节保留。
- **公开范围与读者页**　旧索引重建，代码示例不再触发附件公开。Nginx 实测 `/assets/cover.png`、`/media/test.bmp`、`/files/test/sub/test.pdf`。两版分别核对 52 个文章地址、四种缺失路径、图标和分享标签。Chrome 测试搜索 png、API 和 e 的日期排序第二页，分别为 0、2、3 篇，结果地址和顺序相同。直访文章加载 reader.css。静态 404 只声明 noindex。
- **并发编辑**　两个标签页依次保存站点、友链、分类和关于页，过期提交均返回 412，保留当前输入。分类 ID 更新同步导航与页脚。旧草稿里的过去日期默认按提交时间发布，可取消「发布时使用当前时间」或重新输入时间。日期意图由当前浏览器记忆。
- **扩展功能**　中英文切换及人工译文配对、系列文章、浏览器打印和 EPUB 导出、登录读者友链申请及人工和受信域名自动审核已验证。邮件订阅由本地模拟接收端验证确认、公开新文章、排除草稿、退订。具体限制见[读者语言和导出](reader-languages.md)及[互动设置](community.md)。未向实际邮箱投递，未连接生产验证码服务。
- **存储与缓存**　RustFS 私桶与本地 CDN 代理验证发布前后访问、切回本地后迁回、远端保留副本与本地原件一致。Redis 协议使用 Valkey 容器实测写入、停机后主动检测和降级到内存、恢复远端及关闭缓存。
- **白球挂件**　[安装包与双形象预览](../plugins/baiqiu/README.md)已在隔离 Docker CMS 安装。Chrome 实测通过后台检查四项权限、安装、启用和保存小天使形象。读者端验证首页、文章、友链、账号页排除、触摸、Esc、减少动画、关闭与停用。自动化测试检查安装包只含清单和 HTML，且资源摘要与源码一致。
- **自动化检查**　前端 107 项、Rust 默认 59 项、独立 MySQL 8.4 测试 6 项及静态 Zod 兼容 1 项通过。类型检查、格式化与 Clippy 检查通过。并行测试对密码计算使用限量等待，插件测试子进程就绪后再计时，生产限额保持原设定。

原清单中 ID 24 的 `design` 未配置，未代替站主改写原稿。可在「分类与标签」补建或迁移，导入时也能映射。新增语言文本由站主维护，后台及互动界面仍使用中文。内容包不包含读者、邮件订阅和插件数据。
