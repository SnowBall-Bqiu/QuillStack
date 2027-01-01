# QuillStack 发布包

**项目仍在完善中。** 本版起，Linux 二进制包和 Docker 包都使用同一个 Rust 服务提供 CMS 读者前台、管理后台、API 和分享图，同时内置静态工程导出模板。CMS 前后端一起部署。纯静态站可以继续单独部署。旧版请按其包内说明启动。

## 选择文件

在 [Releases](https://github.com/SnowBall-Bqiu/QuillStack/releases) 下载同一版本的文件。用 `uname -m` 查看架构，`x86_64` 选择 `amd64`，`aarch64` 选择 `arm64`。版本名使用 `v年.月.日`。

| 文件名末尾 | 内容 |
| --- | --- |
| `-linux-<架构>.tar.gz` | Linux 原生 CMS。Rust 可执行文件在 Debian 12 环境构建。含前端资源与源码、启动脚本、中文字体、模板和可选的 Nginx 代理配置。 |
| `-docker-linux-<架构>.tar.gz` | Docker 离线包。包含一个完整的 CMS 镜像、Compose 配置及 CMS 前端源码。 |
| `-compose.yaml` | 从 GHCR 拉取指定版本的 CMS 镜像。无法访问镜像仓库时请使用离线包。 |
| `-static.tar.gz` | 仓库示例文章生成的纯静态站和 Nginx 配置。发布自己的内容需替换示例后重新构建。 |
| `-baiqiu.zip` | 白球官方插件开发示例，可在后台按需安装。默认不启用。 |
| `SHA256SUMS` | 每个附件的 SHA-256。放在下载目录后运行 `sha256sum --check --ignore-missing SHA256SUMS`。 |

两个 CMS 包内的 `frontend-source.tar.gz` 可以在空目录中解压。进入 `frontend/`，用 Node.js 22 运行 `npm ci` 和 `npm run build:cms` 可重建前端资源，生成的目录由同版本 Rust 程序加载。包内 `VERSION` 的第二行记录构建提交。如需对应的 Rust 源码，可从仓库检出该提交。

### v2027.01.01 已有用户

此次更新保留原 Git 标签。新版部署包的构建提交见包内 `VERSION` 和[发布说明](https://github.com/SnowBall-Bqiu/QuillStack/releases/tag/v2027.01.01)。请使用配套的 [Compose 文件](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/quillstack-v2027.01.01-compose.yaml)和 [SHA256SUMS](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/SHA256SUMS)。独立静态站压缩包和白球插件无需重新下载。

**旧版数据卷不会自动迁移。** 在替换配置前，先停服并[复制原 `/data` 内容](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/release-runbook.md#从旧数据卷迁移到-data)。在线部署需要执行 `docker compose pull cms`，离线部署请重新加载新版 `images.tar`。确认新容器能读取旧文章和媒体后再恢复写入。

## 使用 Docker

Compose 只启动 CMS，唯一的挂载为 `./data:/data`。数据库在 `./data/cms.db`，本地图片和附件在 `./data/media/`。路径以 Compose 文件所在目录为准。停止或重建容器后保留整个目录。外部 MySQL 和 S3 数据仍在相应服务中。

首次启动自动建库和创建媒体目录。镜像会按需修复默认目录和数据库文件的权限，再以目录的非 root 属主运行 CMS。目录属于 root 时使用 UID/GID 10001。若仍出现权限错误，请检查宿主机挂载和访问控制，参见[SQLite 和媒体目录权限](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/deployment.md#sqlite-和媒体目录权限)。保留原库和日志文件。

以 `v2027.01.01` 为例，以下标签均支持 Linux amd64 和 arm64，由 Docker 自动选择架构。

| 用途 | 镜像 |
| --- | --- |
| CMS 固定版本，Compose 和离线包默认使用 | `ghcr.io/snowball-bqiu/quillstack:v2027.01.01` |
| CMS 最新稳定版 | `ghcr.io/snowball-bqiu/quillstack:latest` |

在线部署如需跟随稳定版，可将 `services.cms.image` 改为上表的 `latest` 地址。升级时先备份，再执行 `docker compose pull cms` 和 `docker compose up -d --wait cms`。离线部署请保留包内固定标签。

在新目录解压对应架构的 Docker 包，进入包含 `images.tar` 的目录。以下命令使用 Docker Compose v2。

```sh
docker load --input images.tar
```

CMS 首装使用随机令牌，以下命令仅在自己的终端中执行。不要在共享日志里显示令牌。

```sh
export CMS_ADMIN_TOKEN="$(openssl rand -hex 32)"
docker compose up -d --pull never --wait
```

在本地安全终端用 `printf '%s\n' "$CMS_ADMIN_TOKEN"` 读取令牌。打开 [站主后台](http://127.0.0.1:9100/admin/)，创建站主并选择新建站点或导入。之后可以撤掉安装令牌。

```sh
unset CMS_ADMIN_TOKEN
docker compose up -d --no-deps --pull never --force-recreate cms
```

如选择单独的 Compose 文件，把它放在新目录并命名为 `compose.yaml`，省略 `docker load` 和 `--pull never`。其镜像标签按版本固定。默认项目名为 `quillstack-release`。启用插件恢复模式、外部缓存、邮件网关等可选环境变量时，按需加入 `services.cms.environment`。

## 使用 Linux 原生包

1. 将应用目录解压至 `/opt/quillstack` 或其他固定目录。保留 `bin/`、`web/`、`fonts/`、`template.zip` 与 `start.sh` 的相对位置，确保运行账号可读且启动脚本和程序有执行权限。
2. 用普通服务账号在自己的终端设置 `export CMS_ADMIN_TOKEN="$(openssl rand -hex 32)"`，按上文方法读取令牌，再运行 `/opt/quillstack/start.sh`。脚本默认在 `127.0.0.1:9100` 同时提供前台、后台和 API，无需另装 Node.js 或 Nginx。
3. 打开 [站主后台](http://127.0.0.1:9100/admin/) 完成安装。之后停止服务，清除 `CMS_ADMIN_TOKEN`，使用同一账号和数据目录重新启动。正式运行时用进程管理器托管启动脚本。
4. 数据目录默认是 `$XDG_DATA_HOME/quillstack` 或 `$HOME/.local/share/quillstack`。也可设置 `QUILLSTACK_DATA` 为固定绝对路径。数据库与媒体保存在应用目录外。MySQL 配置使用 `DATABASE_URL`，需提前创建空库并做好独立备份。

## 使用静态包

纯静态站单独提供 `-static.tar.gz`。解压后将 `html/` 作为站点根目录发布，无需拉取 QuillStack 镜像。附带的 Nginx 配置默认指向 `/opt/quillstack-static/html`，在本机监听 9002 端口。静态站无需启动 Rust API。

## 上线和升级

在后台保存正式 HTTPS 地址，或用 `CMS_SITE_URL` 覆盖运行时地址。反向代理应将整个域名转发至本机的 `9100` 服务，包内 `nginx.conf` 提供示例。复制浏览器地址即可分享公开文章，请保证社交平台能直接访问原页面及 `/share/images/`。`seo.ogImageCacheLimit` 只控制缓存张数，填 0 仍按需生成。

升级前停止写入，备份整个数据目录和部署配置，在隔离副本上演练恢复。从拆分部署升级时，用旧配置停止 `web` 与 `api`，先迁移数据，再启动新配置中的 `cms`。公开 ZIP 只用于迁移公开内容。详见[部署指南](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/deployment.md)和[恢复手册](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/release-runbook.md)。
