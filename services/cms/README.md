# QuillStack CMS 服务

这是完整 CMS 的 Rust 后端。前台与管理界面由仓库根目录的 `cms-web` 提供。后端使用 SQLite 或 MySQL 保存站点源文件、文章索引和媒体记录，图片原件保存在本地目录或 S3 存储桶。静态版可独立运行。

## 本地运行

使用 Rust 1.96 或更新版本。在 `services/cms` 目录设置独立的 `CMS_ADMIN_TOKEN` 后执行 `cargo run --locked`。打开配套前端的 `/admin/` 创建唯一站主。此令牌具有运维权限，安装后不需要直接调用管理接口时可移除并重启。已创建的站主仍可使用账号与密码登录。不要将任何令牌放进前端配置或静态项目。

| 环境变量 | 用途 |
| --- | --- |
| `CMS_BIND` | 默认监听 `0.0.0.0:8787`。本机开发可设 `127.0.0.1:8787`。 |
| `CMS_SEED_CONTENT` | 设为 `false` 忽略初始内容目录，空数据库可在后台选择创建空站或导入。 |
| `CMS_PUBLIC_API_URL` | 分域部署时的公开 API 根地址，也可使用 `/gateway` 等前缀。留空时兼容 `CMS_API_URL`，显式设 `/` 跟随站点地址。 |
| `DATABASE_URL` | 默认 `sqlite://cms.db?mode=rwc`。也支持 `mysql://用户:密码@主机:3306/库名`，需事先建库并允许创建表和索引。 |
| `CMS_CONTENT_DIR` | 首次启动从指定的 `content/` 和同级 `public/` 图片导入。未设置时按顺序查找 `./content` 和 `../../content`。空库也可通过管理页导入 ZIP。已有库启动时不会重复覆盖。 |
| `CMS_TEMPLATE_FILE` | 设为根项目生成的 `_qs/template.zip`，即可导出含静态项目代码的 ZIP。 |
| `CMS_SITE_URL` | 可覆盖读者看到的网站根地址，用于生成分享页、RSS 和站点地图链接。 |
| `CMS_ALLOWED_ORIGINS` | 逗号分隔的前端来源，默认允许 `http://localhost:9100` 和 `http://127.0.0.1:9100`。 |
| `CMS_CACHE_ENABLED` | 初始默认关闭，开启后缓存文章正文、站点设置和图片。后台保存的开关优先。 |
| `REDIS_URL` / `CMS_CACHE_MB` | 优先使用 Redis，未配置或暂时不可用时回退到本机内存，默认每个实例 32 MiB。 |

Redis 连接失败时后台退避重连。每次写入和站点版本在同一数据库事务提交。实例读取时按库内版本选缓存键，恢复连接后不会继续使用旧版本。单项超过 2 MiB 时直接读取，缓存保留 180 秒。Redis 服务端的容量和淘汰策略由部署方设置。多机部署建议使用 MySQL，SQLite 文件放在本机持久目录。

在本目录执行 `docker build -t quillstack-api:local .` 可构建后端镜像。容器内默认使用 `/data/cms.db`，运行用户 UID 10001 需要该目录写权限。启动时可只读挂载 `/site/content`、`/site/public` 和 `/site/template.zip`，并设置对应变量。生产环境建议通过同源 HTTPS 反向代理访问。

新版本启动前先核对端口与公开地址，再接触数据库与媒体。遇到残缺站点或高版本索引，应停止写入并核对备份。见[上线、升级与恢复](../../docs/release-runbook.md)。

## 读写与迁移

- `GET /healthz` 返回服务和内容初始化状态。`GET /api/public/readyz` 检查有效公开根地址、配置、清单、索引及可选工程模板，未就绪时返回 503。结果在同一内容版本内最多复用 5 秒。`GET /api/public/articles` 支持 `page`、`pageSize`（最大 1000）、`q`、`tag`、`category`、`pinned`、`featured` 和 `sort=date|relevance|updated`。默认置顶优先。最近更新仅包含修改时间晚于发布时间的文章。
- 同系列文章填写相同的 `series` 名称，可选的 `seriesOrder` 为 1 至 1000000 的整数。公开文章详情的 `seriesLinks` 按顺序升序排列，未编号的文章排在后面，编号相同或都未编号时按发布时间从早到晚排列。提交空系列名称会清除该文章的系列和顺序。
- 更新 `/api/admin` 下的 `settings`、`friends`、`about`、`taxonomy`、`community/settings` 时，提交对应 GET 返回的 `editVersion`。插件设置和优先级操作则提交插件列表中该项的版本。版本缺失或已过期时返回 HTTP 412。请保留本地修改，读取最新版本并比较后再提交。版本号仅用于管理接口，不随内容包导出。
- `GET /api/public/articles/resolve?prefix=posts&key=slug` 遵循站点别名设置。`GET /api/public/archives` 按时间倒序返回公开文章的 slug、标题和发布日期。草稿和未来文章均不会进入公开响应、文章关联、标签、订阅或分享页。分享入口为 `/share/{id}`，其余入口有 `/rss.xml`、`/sitemap.xml`、`/api/public/settings`、`/api/public/friends` 和 `/api/public/tags`。
- 管理接口位于 `/api/admin`。支持 `GET /me`、`GET|POST /articles`、`GET|PUT|DELETE /articles/{id}`、`GET|PUT /settings`、`GET|PUT /friends`。上传图片时向 `POST /uploads?name=cover.png` 发送原始文件。站主可通过携带管理令牌的 `GET /media?path=/uploads/文件名` 预览。仅当已发布正文、封面、站点设置或友链引用时才可公开访问该图片。
- 已有文章、页面和修订的修改或删除使用详情中的 `editVersion`。更新时在 JSON 顶层提交，删除时在查询串提交。版本失效返回 412。状态字段 `draft` 必须为布尔值，`status` 可取 `draft`、`published`、`scheduled`，二者须一致。显式设置 `scheduled` 时须使用未来时间。保留修订是默认行为，明确舍弃时随更新提交 `"discardRevision": true`。
- `GET|POST /pages` 和 `GET|PUT|DELETE /pages/{id}` 管理独立页。公开的页面按 `/api/public/pages/{slug}` 查询。修订草稿位于 `/drafts/{article|page}/{id}`。保存修订不改变原始版本的可见性。
- `GET|PUT /taxonomy` 管理分类与标签。通过 `GET|PUT|DELETE /media/library` 管理媒体库图片，删除要传入 `path`。`GET|PUT /cache` 读取缓存状态，或写入 `{"enabled":true}`。账号与评论见[互动配置](../../docs/community.md)。插件接口、配额和恢复模式见[插件规范](../../docs/plugins.md)。
- `GET /preferences/media` 返回可选格式 `availableFormats`、受限后缀 `blockedExtensions` 和服务器上限 `limitBytes`。`PUT /preferences/media` 提交最新 `revision`、已选格式列表 `formats` 和单个文件的字节上限 `maxBytes`，版本冲突返回 409。格式列表使用预设 ID（如 `jpeg` 对应 JPG 与 JPEG）或 1 至 16 位小写字母和数字组成的自定义后缀。默认开启 PNG、JPEG、WebP、GIF、AVIF，每个文件 12 MB，可调整为 1 KB 至 64 MB，按十进制换算。仅限制 `POST /uploads`，上传超限返回 413。
- `GET /media/library` 的 `image` 标记区分图片和下载附件。正文使用 Markdown 链接引用 `/uploads/` 下的附件，公开可见性、删除保护、迁回与导出沿用原有媒体规则。附件以 `Content-Disposition: attachment` 返回。附件和 SVG 均由 CMS 直接提供。
- `GET /media/storage` 读取当前模式、已保存的 S3 配置摘要、远端图片计数和迁回进度。`POST /media/storage/test` 验证 `s3` 对象中的 `endpoint`、`region`、`bucket`、`prefix`、`pathStyle`、`accessKeyId`、`secretAccessKey`。`PUT /media/storage` 传入 `revision`、`mode`，启用 `s3` 时带上同名配置对象，切换为 `local` 时可带 `migrate: true`。`POST /media/storage/migrate` 在本地模式下传入最新 `revision` 即可稍后迁回。任务进度可通过 GET 查看。版本冲突返回 409。
- 可选的 `s3.cdnUrl` 指向桶根目录，省略时保留同一存储位置的原配置，传空字符串关闭。启用后，公开图片和公开分享图会返回指向 CDN 对象路径的 307 响应。站主预览、导出、迁回仍从原存储读取。详见[CDN 配置](../../docs/deployment.md#为公开图片配置-cdn)。
- 向 `POST /import?dryRun=true` 发送 ZIP 原始字节预检。可加 `&scopes=articles,pages` 限定范围。站点设置按字段处理，数组整体比较，范围和快照一同复核。写入前校验快照，冲突拒绝整个事务。分项决策及导出预检协议见[迁移手册](../../docs/migration.md)。`POST /reindex` 合并已保存的分项编辑并重建索引。请勿混用新旧 API，升级、回退与媒体备份步骤见[升级和检查](../../docs/deployment.md#升级和检查)。
- `content/about.md` 是可选的公开关于页面，不能作为文章正文。`GET /api/public/about` 返回 `{content}`，没有文件时内容为空。关于页面及引用的图片会随包导出。
- 同路径的媒体文件只有在内容相同时才会复用。冲突的文件请先更名并更新引用。旧站缺少默认分享图时使用站点头图或 `/favicon.ico`。缺少友链申请邮箱时，预检会提示补填，导出使用不可投递的 `noreply@example.invalid`。
- `GET /export` 下载含三份 YAML、已公开 Markdown 原文和公开引用的媒体库图片的内容包。`?project=true` 还会加入静态源码。外部图片保留链接。导出时排除草稿、未来稿、未登记的正文、未公开图片和非公开扩展字段。发生过滤或编辑的 YAML 会重新排版。完整保留数据需要同时保管数据库和媒体原件。
- 导入时最多 5000 项、单文件 64 MiB、正文和媒体等展开后总计 128 MiB。只导入受信任的站点包。完整项目 ZIP 内的程序代码不会导入数据库。静态网站需要在导出后重新构建发布。
- 上传和静态包导入的图片默认写入 `CMS_MEDIA_DIR`，Docker 默认为 `/data/media`，开发脚本默认为 `services/cms/data/media`。在站主后台可配置 S3 并切换存储位置。[媒体存储与迁回](../../docs/deployment.md#媒体存储)

## 验证

安装根项目依赖后，执行 `cargo test --locked static_zod -- --ignored` 可用静态端的实际 Zod 规则验证旧站导出的三份配置。

`cargo test --locked` 运行 SQLite 及迁移测试。若仓库中存在 `../../content/` 和 `../../_qs/template.zip`，还会校验真实内容和项目模板往返。MySQL 测试需要专用空库，库名以 `quillstack_test_` 开头。设置 `CMS_TEST_MYSQL_URL` 后执行 `cargo test --locked mysql_end_to_end -- --ignored`。不要使用生产库。
