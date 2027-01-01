# GitHub Actions 全量验证

[查看最近的运行](https://github.com/SnowBall-Bqiu/QuillStack/actions/workflows/verify.yml) · [工作流定义](../.github/workflows/verify.yml)

推送到 `main`、提交拉取请求或从 Actions 页面选择 **Run workflow** 都会触发全量验证。对同一分支或同一拉取请求的连续提交，仅保留最新一次运行。核对结果时应使用完整提交 SHA。可将 **Full verification complete** 设置为分支保护的必需检查。任何必需任务失败、取消或跳过，汇总都不会通过。

| 任务 | 范围 |
| --- | --- |
| Node and builds | 在 Linux 和 Windows 使用锁文件安装依赖。检查源码、格式、双端类型和所有 Node 用例，有失败、跳过、取消或待办用例时阻止通过，再构建静态站、CMS 前端、模板及公开 JSON 和 ZIP。 |
| Rust, SQLite, MySQL and migration | 运行 rustfmt、Clippy、默认测试和逐项独立测试。每项 MySQL 测试使用新的空库，按名称比对已注册和实际通过的 Rust 用例。真实 API 演练 SQLite → MySQL → SQLite、损坏包、过期快照、私有草稿、媒体、统计配置及重启。另对两个引擎执行独立的停机备份恢复和索引升级。 |
| Rust / Windows | 在 Windows 构建并运行 Rust 常规和旧配置兼容用例。 |
| Docker deployment | 单独启动静态站，使用 Compose 启动一体化 CMS。核对唯一挂载为 `./data:/data`、进程以普通用户运行且数据库和媒体已落盘。验证就绪状态、旧链接、公开页面、分享图和访问边界，模拟只读数据库文件和媒体目录，重建 CMS 容器后核对草稿、上传和预览。解压 CMS 导出的完整工程，重新安装依赖、检查类型并构建。 |
| Reader | 用 Chromium、Firefox、WebKit 检查读者页面、禁用脚本、浏览器后退、Umami Cloud 模拟授权与撤回。另检查增量复用和真实 Next.js ISR 更新与撤稿。 |
| CMS functional E2E | Chromium、Firefox 和 WebKit 各用一个新数据库。站主首次安装、退出重登、开放注册、保存并发布草稿。移动端读者注册、点赞、提交评论。访客在审核前看不到评论，站主批准后可见，撤稿后文章地址返回 404。业务接口全部连接真实 Rust 服务。 |
| Real Umami | 分别启动临时 PostgreSQL 和自托管 v2.20.2、v3.5.1。三个浏览器访问静态、CMS、ISR 以及 CMS 互动流程，逐项对照真实入库事件及页面路径，检查查询串与撤回行为。 |

工作流以只读仓库权限运行。测试夹具只写入临时运行器的检出副本和独立服务，默认站点需要至少一篇公开文章用于阅读和统计交互。运行时不需要生产数据库、Umami 账号或部署密钥。自托管统计测试允许自动化浏览器，Cloud 场景拦截上报。生产站点的域名、代理和真实云端收数请按 [Umami 指南](umami.md) 单独核对。

## 如何验证数据恢复

[公开内容迁移](../.github/ci/migration.mjs)核对导出的正文、公开媒体与配置，确认私有草稿没有进入公开 ZIP。[整站恢复测试](../.github/ci/recovery.mjs)先通过 API 写入站主、读者、修订、私有草稿和附件、点赞及已批与待审评论。API 停机后复制 SQLite 目录或将 MySQL 逻辑备份导入同引擎的新空库，并复制媒体目录。只在恢复副本上模拟旧索引标记，检查升级后和再次重启后两个角色均能登录、公开数据完整、私有内容对访客不可见。此项使用当前 API 的索引升级代码。实际跨版本发布前，还应按[升级与恢复流程](release-runbook.md)用对应旧版本和备份副本演练。

## 跟踪和排查

在已登录 GitHub CLI 的仓库目录执行下列命令。第一条按当前检出版本定位运行，第二条用其编号跟踪到结束。第三条只显示失败步骤日志。

```sh
gh run list --workflow verify.yml --commit "$(git rev-parse HEAD)"
gh run watch RUN_ID --exit-status
gh run view RUN_ID --log-failed
```

Node 输出及 Rust 用例清单保留 7 天。Linux 调试版 API 仅在同次运行中传给浏览器任务，保留 1 天。CI 不上传数据库、临时站点目录或私有草稿。Pages 发布由独立工作流及 `QS_DEPLOY_PAGES` 控制。

## 发布工作流

[Release packages](../.github/workflows/release.yml) 在 GitHub Release 发布时按标签提交构建。Linux amd64 与 arm64 各自使用原生运行器。从 CMS 镜像中提取对应的可执行文件、前端、字体和模板，重建前端源码，解压产物并检查离线部署、原生服务、首次建站、文章读取、完整工程导出与重启。校验同一提交后，上传[部署附件](release-packages.md)和 SHA256SUMS，并推送对应版本的多架构镜像。

正式发布前请确认目标提交的 **Full verification** 全部通过。发布任务只在需要时申请对应的写入权限。已有附件的摘要必须与构建产物一致，否则工作流会停止，避免意外覆盖。

CMS 镜像标签直接使用版本号，例如 `ghcr.io/snowball-bqiu/quillstack:v2027.01.01`。发布流程从已验证的两个离线包生成多架构索引。仅当 GitHub 将该版本标为最新稳定版时，才把同一索引也标为 `latest` 并核对摘要。预发布版和旧版本重建不会覆盖它。预发布转正时复用已经发布的镜像。纯静态站只发布 `-static.tar.gz` 压缩包。amd64 运行器使用本地临时镜像 ID 验证静态站，静态镜像不打标签，也不写入离线包或 GHCR。

在 Actions 的 **Release packages** 页面选择 **Run workflow**，填入版本号即可演练。默认只生成临时构建产物。若要为已有 Release 重建镜像，在 `main` 上勾选 `publish_images`。该操作会更新 GHCR，保留现有 Release 附件。需要同步更换附件时，请核对构建提交，并按实际保留和替换的文件重新生成 `SHA256SUMS`。
