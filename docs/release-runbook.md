# QuillStack 上线、升级与恢复

首次安装按[部署指南](deployment.md)执行。本文用于已有站点的上线窗口和故障恢复。操作前分别记录静态站、API、数据库、模板和媒体的实际位置。示例中的域名、端口与项目名都需要换成本机值。

## 先确认要迁移的内容

| 目标 | 应保留的材料 | 核对方法 |
| --- | --- | --- |
| 静态站换机器 | 当前可用的整份 `out/`、源码、锁文件、`content/` 和自有的 `public/`、`static/` 资源 | 比对首页、正文、旧链接、图片及站点地图 |
| 静态站导入 CMS | 原始源码目录，或包含 YAML、正文和本地媒体的 ZIP | 在新库预检，先核对正式地址、分类和覆盖项 |
| CMS 生成静态站 | 「站点迁移」的完整工程包，或内容包配套对应版本源码 | 全新解压后安装依赖、构建，检查没有草稿或私有附件 |
| CMS 整站搬迁或升级 | 同一时点的数据库、媒体、对象存储原件、配置、插件资料、旧镜像与对应模板 | 从副本恢复后验证账号、会话、草稿、修订、互动与媒体权限 |
| SQLite 与 MySQL 之间迁移公开内容 | 从来源 CMS 导出的公开包 | 在另一种数据库的新站预检和导入，确认正文及媒体摘要 |

只修改 `DATABASE_URL` 会切换连接目标。公开包不会带走账号、评论、订阅者、未发布内容、插件运行状态和私有配置。需要完整迁移时保留原数据库引擎，使用该引擎的备份恢复工具。没有通用的跨引擎整库转换命令。详见[迁移手册](migration.md)。

## 静态站与手动打包

1. 从独立的干净目录构建。保留旧版完整目录，核对 `seo.siteUrl`、预定发布时间、时区及分析服务归属。首次运行 `npm ci`，再运行 `npm run check` 与 `npm run build`。CMS 导出的精简静态工程使用 `npm run validate:config` 和 `npm run typecheck` 代替完整仓库的检查命令。
2. 静态产物通过检查后才切换到 `out/`。手工构建 CMS 时运行 `npm run build:cms` 和 `npm run build:template`。让同一版本的 Rust 程序通过 `CMS_WEB_DIR` 和 `CMS_TEMPLATE_FILE` 加载 `dist/cms/` 与 `_qs/template.zip`。正式部署建议使用包含中文字体的完整发布包。
3. 旧版 `runtime-config.json` 可随旧站备份，新版不读取该文件。将公开域名保存到后台的站点设置，或使用 `CMS_SITE_URL`。移除旧的 API 域名配置，将整个站点转发至同一个 CMS 实例。
4. 只上传成功构建的完整产物。生成期间 `public/` 中的衍生文件可能提前刷新。目录切换有两次改名，短时间内目标路径可能不存在。持续对外服务时先上传独立版本目录、验收后再切换托管平台的版本指针，保留旧哈希资源直到旧页面不再使用。
5. 每种产物本机只留上一版，分别位于 `_qs/static-previous/out/` 和 `_qs/cms-previous/cms/`。校验发现备份被修改时停止轮换。切换失败会尝试恢复，若回退也失败，按报错保存 `_qs/` 中临时目录里的 `previous/`。强制关机后先找齐旧版、备份和临时目录，再决定是否重试。确认所有构建进程退出后再处理异常锁。不要将 `_qs/` 暴露到站点根目录。

启用 ISR 时，在独立目录运行 `npm run test:isr`，再用 `npm run build:isr` 和 `npm run start:isr -- --hostname 127.0.0.1 --port 9002` 构建和启动新实例。检查一篇定时文章的发布与撤下，确认旧缓存不会跨版本继续使用。回退时连同匹配的服务端构建、内容和配置一起切回。

## CMS 升级前备份

**先保留能恢复的旧版本。** 记录实际 Compose 项目名、镜像 ID、宿主机的挂载路径及命名卷、环境变量的来源、数据库版本和 API 用户权限。新构建会覆盖同名的本地镜像标签，应先给当前镜像加独立的版本标签或保存镜像归档。将配置和凭据存放在受控位置，避免将 `docker compose config` 的完整输出贴入报告。

1. 阻止新写入，暂停自动发布、订阅和同步任务。等待媒体迁回与正在进行的导入结束。停止所有使用同一数据库的 API，包括其他机器和旧项目的副本。
2. SQLite 默认在 Compose 文件旁的 `./data/cms.db`。停机后备份整个 `./data/`，包括可能存在的 WAL 等辅助文件、`media/` 和配置。旧命名卷也应先保留一份完整备份。在线复制需使用 [SQLite 一致性备份接口](https://sqlite.org/backup.html)，并另外保证媒体在同一时点。
3. MySQL 站点在停止写入后做可恢复备份。使用 [mysqldump](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html) 时核对表类型、权限与版本。对事务表可用 `--single-transaction --quick --hex-blob`，期间暂停结构变更。连接凭据使用受限配置文件。数据库备份之外还要保存本地媒体目录。
4. S3 需要保留实际对象、版本号或同一时点的快照及可用的访问配置。数据库中有路径和摘要，二者不足以重建原件。按文件核对大小和 SHA-256，保留原属主和目录权限。
5. 用独立项目名、空白恢复目录或数据库、隔离的缓存和外发网络恢复副本。先恢复原有数据库与媒体，再启动旧镜像，禁止发出真实邮件、插件请求或统计。检查站主登录、评论和修订后，才在另一份副本演练升级。数据库内也可能保存外发配置，单独清空宿主机环境变量不足以隔离。

## 从旧数据卷迁移到 data

首次切换之前，在**旧 Compose 文件所在目录**执行。下面假定原服务叫 `cms`。如果是早期拆分部署，先停止 `web`，把下方的 `service=cms` 改为 `service=api`。请先确认原容器内的数据库和媒体都在 `/data`。自定义路径和外部数据库须另行备份。

```sh
(
  set -eu
  service=cms
  old=$(docker compose --profile cms ps -aq "$service")
  test -n "$old"
  docker inspect --format '{{range .Mounts}}{{println .Destination .Name .Source}}{{end}}' "$old"
  test ! -e ./data
  docker compose --profile cms stop "$service"
  mkdir -m 700 ./data
  if [ "$(id -u)" = 0 ]; then
    docker cp -a "$old:/data/." ./data/
  else
    docker cp "$old:/data/." ./data/
  fi
  ls -la ./data
)
```

如果 `./data` 已存在，请先检查内容，避免覆盖或混合两个站点。复制完成后核对 SQLite 文件、可能存在的辅助文件和媒体数量。保留原卷与旧配置，确认备份可恢复后再替换 Compose 文件。新文件应与 `data/` 位于同一目录。旧容器已删除时，可从停机备份恢复该目录。不要在空站重新初始化，也不要执行 `docker compose down -v`。

## CMS 切换与回退

先停服并按上文备份。使用发行版时，在线执行 `docker compose pull cms`，离线执行 `docker load --input images.tar`，再启动配套的 Compose 文件。沿用相同版本号的更新也需要重新拉取或加载镜像。以下命令用于源码版。

```sh
docker compose ps -a
docker compose stop cms
docker compose build cms
docker compose up --no-build -d --wait
docker compose ps -a
```

- 保持数据库、环境设置与 `./data/` 的位置不变，避免新旧服务同时写入。旧配置里额外的邮件、插件、Redis 等环境变量请按[部署指南](deployment.md#用-docker-启动)按需传入。
- CMS 会以数据目录的非 root 属主运行。Docker 在 Linux 上首次创建的 root 目录默认使用 UID/GID 10001。启动脚本会按需调整挂载目录、默认媒体目录、SQLite 文件和辅助文件的权限，并处理从旧备份恢复的私有上传文件。若宿主机拒绝授权，请按[权限排查说明](deployment.md#sqlite-和媒体目录权限)检查挂载。
- 已有站点若显示为空站，应停止写入并确认挂载来源、数据库名称和配置。不要清空表、手改版本号或重新初始化。
- 需要回退时暂停流量和所有写入，另存升级后的数据库、媒体及日志。在新的恢复目标中恢复升级前匹配的数据库、文件、配置、模板和旧镜像，通过下方验收后切回。恢复到旧时点会遗漏后续写入，先核对并另行处理新增数据。避免旧 API 直接写入新版库。单篇修订合并限制见[升级和检查](deployment.md#升级和检查)。

## 切流前只读检查

在项目根目录使用 Node.js 22 执行。托管站点应使用最终的 HTTPS 地址。测试域名和公开地址不同时，用 `--site` 检查实际发布地址。以下示例按部署方式任选一条。

```sh
npm run verify:deployment -- --target static --url http://127.0.0.1:9002 --site https://blog.example.org
npm run verify:deployment -- --target cms --url http://127.0.0.1:9100 --site https://blog.example.org
npm run verify:deployment -- --target cms --url https://blog.example.org --site https://blog.example.org
npm run verify:deployment -- --target isr --url http://127.0.0.1:9002 --site https://blog.example.org
```

命令仅对 `--url` 指定的站点发送匿名 GET 请求，不跟随重定向、不执行页面代码、不请求统计服务。`--site` 只做比对。CMS 检查包含首页及第一篇公开文章的规范地址、Open Graph 和 Twitter 分享图标签与同源 JPEG 响应，未发布文章的空博客只检查首页。若启用了 Umami 且限定了域名，显式传入的 `--site` 也必须在允许列表内。该命令与阅读端共用配置校验，只验证本地规则，实际收数需要另行确认。返回非零表示需要排查，先确认使用的是重定向后的最终地址。健康检查返回 200 的空站仍可安装，但 `/api/public/readyz` 应为 503，公开站点验收需等到初始化完成。

最后用浏览器打开首页、旧文章地址、分页、搜索、RSS、站点地图及分享卡片。检查后台登录、读者登录、私有草稿与附件不可见、播放跳转、媒体库预览和工程导出。在测试域名核对跨域来源与 [Umami](umami.md) 同意、撤回和真实收数。上线后留存回退材料，直到观察期和写入核对均完成。
