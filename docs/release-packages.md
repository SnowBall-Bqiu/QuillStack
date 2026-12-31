# QuillStack 发布包

**项目仍在完善中。** CMS 的 Linux 二进制包和 Docker 包都会同时提供前端和后端，包括读者前台、管理后台、Rust API 和静态工程导出模板。后续版本将不再支持把 CMS 前端和后端分开部署。当前分离部署配置仍保留，已有站点请提前规划迁移。纯静态站可以继续单独部署。

## 选择文件

在 [Releases](https://github.com/SnowBall-Bqiu/QuillStack/releases) 下载同一版本的文件。用 `uname -m` 查看架构，`x86_64` 选择 `amd64`，`aarch64` 选择 `arm64`。版本名使用 `v年.月.日`。

| 文件名末尾 | 内容 |
| --- | --- |
| `-linux-<架构>.tar.gz` | Linux 原生 CMS。Rust 可执行文件在 Debian 12 环境构建。含网页、启动脚本、模板、Nginx 配置和前端源码。 |
| `-docker-linux-<架构>.tar.gz` | Docker 离线包。含静态站、CMS 网页、API、模板四个镜像，以及 Compose 配置和前端源码。 |
| `-compose.yaml` | 只下载 Compose 配置时，需能从 GHCR 拉取对应版本的四个镜像。不能访问镜像仓库时请使用离线包。 |
| `-static.tar.gz` | 仓库示例文章生成的纯静态站和 Nginx 配置。发布自己的内容需替换示例后重新构建。 |
| `-baiqiu.zip` | 白球官方插件开发示例，可在后台按需安装。默认不启用。 |
| `SHA256SUMS` | 每个附件的 SHA-256。放在下载目录后运行 `sha256sum --check --ignore-missing SHA256SUMS`。 |

两个 CMS 包内的 `frontend-source.tar.gz` 可以在空目录中解压。进入 `frontend/`，用 Node.js 22 运行 `npm ci` 和 `npm run build:cms` 可重建前端。完整工程及 Rust 源码见该版本的 GitHub 源码包。

## 使用 Docker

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
docker compose --profile cms up -d --no-deps --pull never --force-recreate api
```

如选择单独的 Compose 文件，把它放在新目录并命名为 `compose.yaml`，省略 `docker load` 和 `--pull never`。其镜像标签按版本固定。默认项目名为 `quillstack-release`，升级现有站点前请确认原项目名和所有卷的实际名称，避免连接空卷。

## 使用 Linux 原生包

1. 将解压后的应用目录放在 `/opt/quillstack`，确保运行账号可以读取该目录。安装 Nginx，将包内的 `nginx.conf` 作为站点配置放在 `http` 配置段包含的目录里。只把 `/opt/quillstack/web` 作为网页根目录。使用 `nginx -t` 检查配置后重载。
2. 用普通服务账号在自己的终端设置 `export CMS_ADMIN_TOKEN="$(openssl rand -hex 32)"`。按上文方法读取令牌，再运行 `/opt/quillstack/start.sh`。脚本在前台启动 API，默认监听本机 8787 端口。Nginx 为前台、后台及 API 提供统一的 9100 端口。
3. 打开 [站主后台](http://127.0.0.1:9100/admin/) 完成安装。之后停止服务，清除 `CMS_ADMIN_TOKEN`，使用同一账号和数据目录重新启动。正式运行时用进程管理器托管启动脚本。
4. 数据目录默认是 `$XDG_DATA_HOME/quillstack` 或 `$HOME/.local/share/quillstack`。也可设置 `QUILLSTACK_DATA` 为固定绝对路径。数据库与媒体保存在应用目录外。MySQL 配置使用 `DATABASE_URL`，需提前创建空库并做好独立备份。

## 使用静态包

将静态包的 `html/` 作为站点根目录发布。附带的 Nginx 配置默认指向 `/opt/quillstack-static/html`，在本机监听 9002 端口。静态站无需启动 Rust API。

## 上线和升级

对外服务前将 `CMS_SITE_URL` 改为正式 HTTPS 地址，通过反向代理接入本机服务。先备份数据库、媒体和部署配置，在隔离副本上演练恢复，再换用新版本。保留原数据卷，不要执行 `docker compose down -v`。公开 ZIP 只用于迁移公开内容。详见[部署指南](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/deployment.md)和[恢复手册](https://github.com/SnowBall-Bqiu/QuillStack/blob/main/docs/release-runbook.md)。
