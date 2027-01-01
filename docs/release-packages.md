# QuillStack 发布包

**项目仍在完善中。** 本版起，Linux 二进制包和 Docker 包都使用同一个 Rust 服务提供 CMS 读者前台、管理后台、API 和分享图，同时内置静态工程导出模板。CMS 前后端一起部署。纯静态站可以继续单独部署。旧版请按其包内说明启动。

## 选择文件

在 [Releases](https://github.com/SnowBall-Bqiu/QuillStack/releases) 下载同一版本的文件。用 `uname -m` 查看架构，`x86_64` 选择 `amd64`，`aarch64` 选择 `arm64`。版本名使用 `v年.月.日`。

| 文件名末尾 | 内容 |
| --- | --- |
| `-linux-<架构>.tar.gz` | Linux 原生 CMS。Rust 可执行文件在 Debian 12 环境构建。含前端资源与源码、启动脚本、中文字体、模板和可选的 Nginx 代理配置。 |
| `-docker-linux-<架构>.tar.gz` | Docker 离线包。包含 `cms` 和 `static` 两个完整镜像、Compose 配置及 CMS 前端源码。 |
| `-compose.yaml` | 从 GHCR 拉取所选服务的对应版本镜像。无法访问镜像仓库时请使用离线包。 |
| `-static.tar.gz` | 仓库示例文章生成的纯静态站和 Nginx 配置。发布自己的内容需替换示例后重新构建。 |
| `-baiqiu.zip` | 白球官方插件开发示例，可在后台按需安装。默认不启用。 |
| `SHA256SUMS` | 每个附件的 SHA-256。放在下载目录后运行 `sha256sum --check --ignore-missing SHA256SUMS`。 |

两个 CMS 包内的 `frontend-source.tar.gz` 可以在空目录中解压。进入 `frontend/`，用 Node.js 22 运行 `npm ci` 和 `npm run build:cms` 可重建前端资源，生成的目录由同版本 Rust 程序加载。包内 `VERSION` 的第二行记录构建提交。如需对应的 Rust 源码，可从仓库检出该提交。

### v2027.01.01 已有用户

本次更新保留原 Git 标签。新版 Linux 和 Docker 包使用[提交 `1ea5691`](https://github.com/SnowBall-Bqiu/QuillStack/tree/1ea5691d9b43fc48e8906613efc9bcec753ef4de) 构建，详见[双架构安装测试](https://github.com/SnowBall-Bqiu/QuillStack/actions/runs/53117022813)。如果之前下载过这个版本，请重新下载对应架构的包、[Compose 文件](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/quillstack-v2027.01.01-compose.yaml)和 [SHA256SUMS](https://github.com/SnowBall-Bqiu/QuillStack/releases/download/v2027.01.01/SHA256SUMS)。独立静态站压缩包和白球插件无需重新下载。

## 使用 Docker

以 `v2027.01.01` 为例，以下标签均支持 Linux amd64 和 arm64，由 Docker 自动选择架构。

| 用途 | 镜像 |
| --- | --- |
| CMS 固定版本，Compose 和离线包默认使用 | `ghcr.io/snowball-bqiu/quillstack:v2027.01.01` |
| CMS 最新稳定版 | `ghcr.io/snowball-bqiu/quillstack:latest` |
| 独立静态站 | `ghcr.io/snowball-bqiu/quillstack:static-v2027.01.01` |

在线部署如需跟随稳定版，可将 `services.cms.image` 改为上表的 `latest` 地址。升级时先备份，再执行 `docker compose --profile cms pull cms` 和 `docker compose --profile cms up -d --wait cms`。离线部署请保留包内固定标签。

在新目录解压对应架构的 Docker 包，进入包含 `images.tar` 的目录。以下命令使用 Docker Compose v2。只运行需要的版本。

```sh
docker load --input images.tar
docker compose --profile static up -d --pull never
```

纯静态站监听本机 9002 端口。CMS 首装使用随机令牌，以下命令仅在自己的终端中执行。不要在共享日志里显示令牌。

```sh
export CMS_ADMIN_TOKEN="$(openssl rand -hex 32)"
docker compose --profile cms up -d --pull never --wait
```

在本地安全终端用 `printf '%s\n' "$CMS_ADMIN_TOKEN"` 读取令牌。打开 [站主后台](http://127.0.0.1:9100/admin/)，创建站主并选择新建站点或导入。之后可以撤掉安装令牌。

```sh
unset CMS_ADMIN_TOKEN
docker compose --profile cms up -d --no-deps --pull never --force-recreate cms
```

如选择单独的 Compose 文件，把它放在新目录并命名为 `compose.yaml`，省略 `docker load` 和 `--pull never`。其镜像标签按版本固定。默认项目名为 `quillstack-release`，升级现有站点前请确认原项目名和所有卷的实际名称，避免连接空卷。

## 使用 Linux 原生包

1. 将应用目录解压至 `/opt/quillstack` 或其他固定目录。保留 `bin/`、`web/`、`fonts/`、`template.zip` 与 `start.sh` 的相对位置，确保运行账号可读且启动脚本和程序有执行权限。
2. 用普通服务账号在自己的终端设置 `export CMS_ADMIN_TOKEN="$(openssl rand -hex 32)"`，按上文方法读取令牌，再运行 `/opt/quillstack/start.sh`。脚本默认在 `127.0.0.1:9100` 同时提供前台、后台和 API，无需另装 Node.js 或 Nginx。
3. 打开 [站主后台](http://127.0.0.1:9100/admin/) 完成安装。之后停止服务，清除 `CMS_ADMIN_TOKEN`，使用同一账号和数据目录重新启动。正式运行时用进程管理器托管启动脚本。
4. 数据目录默认是 `$XDG_DATA_HOME/quillstack` 或 `$HOME/.local/share/quillstack`。也可设置 `QUILLSTACK_DATA` 为固定绝对路径。数据库与媒体保存在应用目录外。MySQL 配置使用 `DATABASE_URL`，需提前创建空库并做好独立备份。

## 使用静态包

将静态包的 `html/` 作为站点根目录发布。附带的 Nginx 配置默认指向 `/opt/quillstack-static/html`，在本机监听 9002 端口。静态站无需启动 Rust API。

## 上线和升级

在后台保存正式 HTTPS 地址，或用 `CMS_SITE_URL` 覆盖运行时地址。反向代理应将整个域名转发至本机的 `9100` 服务，包内 `nginx.conf` 提供示例。复制浏览器地址即可分享公开文章，请保证社交平台能直接访问原页面及 `/share/images/`。`seo.ogImageCacheLimit` 只控制缓存张数，填 0 仍按需生成。

升级前备份数据库、媒体和部署配置，在隔离副本上演练恢复。从拆分部署升级时，用旧配置停止 `web` 与 `api`，保留原项目名、数据库及 `cms-data` 数据卷，再启动新配置中的 `cms`。保留原数据卷，不要执行 `docker compose down -v`。公开 ZIP 只用于迁移公开内容。详见[部署指南](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/deployment.md)和[恢复手册](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/release-runbook.md)。
