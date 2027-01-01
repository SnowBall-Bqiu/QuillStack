# QuillStack CMS 插件开发与运维规范 1.0

插件只在 CMS 中启用。纯静态站不依赖插件服务。导出内容或完整静态工程时，插件代码、插件路由、私有记录和后台设置都留在 CMS 中。要让同一功能出现在另一套 CMS 上，须重新安装插件并重新授权。

## 五分钟试用

1. 在管理后台打开插件管理，上传 [公告清单](plugins/examples/announcement.json)。预检显示 `example.announcement`、版本、所需权限、资源上限和扩展位置。核对文件来源与 SHA-256，再批准 `ui.public` 并安装。
2. 安装后先确认停用状态。启用并刷新博客首页，按 Esc 或关闭按钮退出公告。同一会话内刷新不应再次弹出。
3. 上传 [小猫挂件](plugins/examples/cat.zip)，核对图片和权限。启用后在「小猫位置」中把 `corner` 改为 `top-right`，刷新前台确认生效。试填 `center` 应收到校验错误。停用后公开接口和原图片地址均不再返回该挂件。
4. 上传 [示例事件处理器](plugins/examples/events.zip)，授权并启用。发布一篇新文章再撤回，等待两次成功记录。后台插件存储的 `deliveries` 应为 2。启用时已有的公开文章不重复通知。
5. 上传 [后台计数工具](plugins/examples/tools.zip)，进入「计数工具」运行一次。它和事件示例用相同的 Wasm 程序，在独立数据空间各自计数。

| 安装文件 | 可见行为 | 验收重点 |
| --- | --- | --- |
| [announcement.json](plugins/examples/announcement.json) | 首页公告 | 会话频次、可关闭 |
| [page.json](plugins/examples/page.json) | 独立页 `/reading-guide` | 直达、分享、独占路由冲突、停用后取消注册 |
| [settings.json](plugins/examples/settings.json) | 后台偏好设置表单 | 整数上下限、布尔类型和保存 |
| [cat.zip](plugins/examples/cat.zip) | 小猫挂件、动效、后台菜单 | 公开字段绑定与设置校验 |
| [白球 · 官方插件开发示例](../plugins/baiqiu/README.md) | 右侧挂件与两种形象 | 沙箱消息、设置绑定与页面选择 |
| [frame.zip](plugins/examples/frame.zip) | 文章和后台中的计时器 | iframe 沙箱、主题消息和停用回收 |
| [tools.zip](plugins/examples/tools.zip) | 后台操作按钮 | 独立进程、私有存储 |
| [events.zip](plugins/examples/events.zip) | 发布和撤稿后更新计数 | 通知顺序、异常隔离、独立进程 |

带有资源或入口的 JSON 只是清单。请上传同名 ZIP。仓库根目录安装好 npm 依赖后，可运行 `node docs/plugins/examples/build.mjs` 重建四个 ZIP。示例使用 [计时器 HTML](plugins/examples/timer.html)、[计数器 Wasm 文本源码](plugins/examples/worker.wat) 和 [打包脚本](plugins/examples/build.mjs)。静态模板不会打包这些文件。

## 包结构与兼容规则

纯声明式插件可直接上传 UTF-8 JSON。其他插件应提供根目录含 `manifest.json` 的 ZIP。清单外每个文件都要在 `assets` 中列出，`integrity` 的键为对应路径，值按原始字节计算，格式为 `sha256:` 加 64 个小写十六进制字符。相对路径由 ASCII 字母、数字、连字符和下划线组成，目录以 `/` 分隔，末尾为扩展名。拒绝软链接、重复路径、未登记文件和无法验证的资源。插件不会解压到站点目录。

压缩前后分别不超过 2 MiB。清单及浏览器入口各不超过 64 KiB，Wasm 入口不超过 256 KiB。最多 128 个资源、160 个 ZIP 条目。允许 PNG、JPEG、WebP、GIF 和声明的 HTML/Wasm 入口。文件摘要可用于检查传输一致性。发布者和来源由开发者填写，没有内建第三方签名认证。站主应通过可信发布渠道独立核对整包摘要。

参阅 [清单 Schema](plugins/manifest.schema.json) 与 [事件 Schema](plugins/event.schema.json)。PowerShell 7.4 及以上版本可从仓库根目录校验样例结构。

```powershell
Get-ChildItem -Path docs/plugins/examples/*.json | ForEach-Object {
  Test-Json -LiteralPath $_.FullName -SchemaFile docs/plugins/manifest.schema.json
}
Test-Json -LiteralPath docs/plugins/fixtures/post-published.json -SchemaFile docs/plugins/event.schema.json
```

最终安装检查还会验证文件、扩展关联、宿主兼容性、依赖图、路径、默认值、权限和 Wasm 入口。预检和安装分别执行，安装必须提交预检时同一份文件及摘要。

| 字段 | 规则 |
| --- | --- |
| `id`、`name`、`publisher` | 稳定点分小写 ID 至多 128 字节。每段以字母开头，只用小写字母、数字和连字符，每段至多 48 字符。名称和发布者各至多 100 字。升级必须保留发布者。 |
| `source`、`changelog` | 可选 HTTPS 来源地址和更新说明。不得在 URL 中嵌入账号凭据。 |
| `apiVersion`、`version`、`requires` | 宿主 API 固定为 `1.0`。版本为三个无前导零的非负整数。依赖映射的值为最低版本，主版本必须一致。最多 32 项。拒绝循环依赖、缺失、未启用或不兼容的依赖。 |
| `entry` | `declarative` 必须为真。`browser` 指向单文件 HTML，`server` 指向无导入的 WebAssembly 核心模块。入口应和实际扩展相符。 |
| `contributes`、`permissions` | 1 至 64 个扩展，各有插件内唯一的 `id` 和已知 `point`。权限不重复。未知字段、能力和扩展点拒绝安装。 |
| `settingsSchema` | 至多 64 项。每项包含 `title`、`type`、`default`。`boolean` 只接受布尔值，`integer` 需要 `minimum`、`maximum`，`string` 需要 `maxLength`，至多 500 字。 |
| `dataVersion`、`migration` | 数据版本从 1 开始。跨数据版本按下文逐级升级。 |
| `limits`、`failurePolicy` | 所有配额必须明确申报。`onError` 固定为 `skip`，`pauseAfter` 为 1 到 10 次连续失败。 |

## 界面扩展

声明式内容应作为普通文本呈现。宿主决定布局、主题、焦点、交互和节点数量。前台列表按站主指定的优先级从高到低排序，同值按插件 ID、扩展 ID 升序。

| 扩展点 | 必填字段及约束 |
| --- | --- |
| `site.dialog` | `title`、`content`、`on`、`frequency`、`dismissible: true`。触发范围为 `home`、`post` 或 `page`，频次为 `session`、`once` 或 `daily`。宿主同时只打开一个弹窗并恢复焦点。 |
| `post.after` | `title`、`content`。在正文后展示一张卡片。 |
| `site.overlay` | `asset`、`alt`、`placement`、`dismissible: true`。位置为 `top-left`、`top-right`、`bottom-left` 或 `bottom-right`。 |
| `site.page` | `path`、`title`、`summary`、`content`。路径以 `/` 开始，至多 160 字符，各段遵循扩展 ID 规则。保留文章、后台、API、账号、资源、独立页面等内置路由。已安装插件的独占路径不能重复。 |
| `site.effect` | `on`、`effect`。只允许 `confetti`、`snow`、`sparkle`，尊重减少动态效果的偏好。 |
| `site.frame` | `on`、`title`，由 `entry.browser` 加载受限 iframe。可选的 `placement` 只接受 `edge-right`，表示贴靠页面右侧。省略时沿用原位置。`alternate` 是可选的布尔值，供插件切换显示模式。 |
| `admin.menu` | `label` 和 `page`。后者必须引用本插件已定义的 `admin.page` 扩展 ID。 |
| `admin.page` | `title`、`view`。可取 `settings`、`frame` 或 `action`，分别为设置表单、受限 iframe、站主触发的 Wasm 工具。 |
| `post.published`、`post.withdrawn` | `handler` 为插件内处理器标识。每种事件最多注册一次，由同一 Wasm 入口按事件名分派。 |

标题、标签或替代文字最多 100 字，摘要 280 字，展示正文 4096 字。公开扩展可通过显式 `bindings` 让某个设置决定标题、替代文字、正文或挂件位置。例如 `{"placement":"corner"}` 读取 `corner` 这个字符串配置。仅绑定后的展示值会出现在公开接口，勿绑定私有信息。见 [小猫清单](plugins/examples/cat.json)。

### 浏览器消息

`site.frame` 可以用 `"alternate": true` 固定启用替代模式，也可以用 `"bindings": {"alternate": "variant"}` 读取 `settingsSchema` 中名为 `variant` 的布尔设置。绑定需要授予 `config.read`，若要由站主修改设置，还需 `config.write`。绑定值优先于固定值。公开扩展列表只传递解析后的布尔值，隐藏配置名和未绑定的设置。未声明该选项的插件沿用原有显示方式。

浏览器入口是内联 CSS 和脚本的单文件 HTML。公开页面使用宿主返回的 `frameUrl`，后台通过已登录请求取得本插件 HTML 后载入 `srcDoc`。均要求 `sandbox="allow-scripts"`，不允许同源权限、弹窗、表单或顶层导航。文档 CSP 限制外部加载和连接，图片只允许内联 data URL。宿主不得向 iframe 传入管理凭据、私有存储或任意执行接口。

宿主向 iframe 发送主题通知 `{"type":"qs.theme","theme":"light","alternate":true}`，主题也可为 `dark`。接收方验证 `event.source === parent`、消息类型和值，仅在 `event.data.alternate === true` 时启用替代模式，以兼容未携带该字段的通知。右侧挂件被轻点后可发送 `{"type":"qs.interact"}` 来短暂显示宿主的关闭按钮，也可以发送 `{"type":"qs.close"}` 自行关闭。父页面只响应当前沙箱窗口且来源为 `null` 的消息。停用或卸载时宿主移除 iframe。浏览器不保证 iframe 拥有独立系统进程或严格内存上限，请仅安装可信来源的浏览器插件。

## HTTP 接口和授权

后台接口统一经站主鉴权。普通读者不能调用管理、修改配置或执行后台动作。API 成功时返回 JSON，失败时通常返回 `{"error":"原因"}`。无效数据为 400，未登录或未获站主权限为 401，缺失或已停用的公开资源为 404，路由或依赖冲突为 409。所有地址相对 CMS API 根地址。

| 方法与路径 | 参数及结果 |
| --- | --- |
| `GET /api/admin/plugins` | 返回 `safeMode`、`items`。每项包含清单、授权、配置、存储、状态、安装时间、历史、队列与恢复版本。 |
| `POST /api/admin/plugins/inspect` | 请求体为原始 ZIP 或 JSON 文件。返回 `manifest`、`sha256`、`upgrade`、`addedPermissions`。 |
| `POST /api/admin/plugins/install` | 原文件作请求体，查询参数 `sha256` 和逗号分隔的 `grants`。批准范围必须与清单相等。初装停用，已启用插件升级后维持启用状态。 |
| `PUT /api/admin/plugins/{id}` | 请求体含 `action`。支持 `enable`、`disable`、`config`、`priority`、`rollback`、`uninstall`、`purge`。 |
| `POST /api/admin/plugins/{id}/action` | 站主手动执行已登记操作。输入 `page`、`input`，可选 `draftId`、`getUrl`、`approval`。 |
| `GET /api/admin/plugins/{id}/frame` | 仅提供已启用且已授权的后台 HTML 入口。 |
| `GET /api/public/plugins` | 返回当前启用的公开扩展数组。除声明字段外还含 `pluginId`、`version`、`priority`，按需返回 `assetUrl`、`frameUrl` 或 `shareUrl`。 |
| `GET /api/public/plugins/page?path=/reading-guide` | 按路径返回单个独立页面的声明与正文。 |
| `GET /api/public/plugins/{id}/asset/{key}` | `key` 是已登记的挂件 ID，只能取得对应图片。 |
| `GET /api/public/plugins/{id}/frame` | 已登记的公开 iframe 入口。 |
| `GET /share/plugins/{id}/{key}` | 兼容旧的分享链接。公开插件页面可直接复制浏览器地址，首份 HTML 中已包含标题、摘要、规范地址及分享图。 |

配置示例为 `{"action":"config","editVersion":"<当前版本>","config":{"corner":"bottom-right"}}`。每次提交全量配置，省略字段使用默认值。优先级示例为 `{"action":"priority","editVersion":"<当前版本>","priority":20}`，允许 -999 至 999。两项操作均须使用插件列表中该插件的最新 `editVersion`。版本缺失或已过期时返回 HTTP 412，核对当前配置后再提交。

| 权限 | 使用范围 |
| --- | --- |
| `ui.public`、`ui.admin` | 前台展示、站主后台扩展分别授权。 |
| `config.read`、`config.write` | 仅本插件设置。设置页需两者，同时需要 `ui.admin`。 |
| `storage.read`、`storage.write` | 仅本插件私有键值空间。按数据库和插件 ID 隔离。 |
| `events.published`、`events.withdrawn` | 分别接收公开、撤回通知。事件不包含草稿或文章正文。 |
| `draft.read` | 仅在站主手动调用后台工具并传入 `draftId` 时，宿主读取该草稿的标题和正文。 |
| `content.write` | 后台工具可提出创建新草稿的建议，经站主二次确认后执行。 |
| `site.manage` | 后台工具可提出更新站点简介，经站主二次确认后执行。 |
| `network.request` | 站主手动传入 `getUrl`，必须与服务器 `CMS_PLUGIN_GET_URLS` 中逗号分隔的 HTTPS 地址之一完全相同。只支持 GET，禁用重定向，最多 2 秒、8 KiB UTF-8 响应。 |

后四项能力仅用于 `admin.page` 的 `action` 视图，均需单独授权。站主发起工具调用时建议先核对涉及的内容与外部服务。Wasm 不能直接调用数据库、网络、文件系统或插件管理接口。

## 服务端 ABI 和事件

服务端入口采用 WebAssembly 核心模块，不能依赖 WASI 或其他导入。模块须导出 `memory` 和 `handle(i32, i32) -> i64`。宿主从偏移 0 写入至多 65536 字节的 UTF-8 JSON，然后传入偏移和长度。程序不要把静态数据放在这一区域。返回值高 32 位为响应指针，低 32 位为 UTF-8 JSON 字节数。读取范围必须在模块内存中，输出上限 64 KiB。

可参考[发布事件样本](plugins/fixtures/post-published.json)。请求共同字段为 `apiVersion`、`siteId`、`pluginId`、`requestId`、`deadline`、`event`。站点标识取自 `CMS_PLUGIN_SITE_ID`，默认值为 `default`。只有对应权限已批准时，才会携带 `config` 或 `storage`。这些字段也计入输入总大小。

- 文章事件另含 `eventId`、`handler`、`contentId`、`contentVersion` 和 `occurredAt`。版本为该插件的持久递增序号。事件处理可以依据 `event` 或 `handler` 分派。
- 后台操作的 `event` 为 `admin.action`，另含 `page`、`input`。按站主选择与授权，可能带有 `draft` 或 `response`。
- 返回 JSON 对象。支持 `message`、`set`、`delete`、`increment`、`proposal`，不接受其他键。`message` 最多 4096 字节，`set` 为键值对象，`delete` 和 `increment` 各接收一个键名。键名最多 64 个 ASCII 字母、数字、下划线或连字符。按设置、删除、递增顺序提交。计数器需要读写两项权限。

例如，返回 `{"increment":"deliveries","message":"已完成一次调用"}` 会增加计数。空对象表示成功且无需更新。后台工具可返回 `{"proposal":{"kind":"description","description":"新的站点简介"}}` 或 `{"proposal":{"kind":"draft","title":"标题","content":"Markdown"}}`。宿主先将建议和摘要 `approval` 返回给站主，站主同意后以相同参数加 `approval` 再次发起操作。仅当前版本返回相同建议时才执行。提议步骤应避免同时产生其他持久化副作用。

简介提议还绑定站点设置版本。提议后若配置发生变化，原授权无法直接覆盖新配置，需重新发起并核对。工具执行和业务写入分别留痕，核对修改是否生效时请查看 `admin.apply` 结果。公开插件页在启用且具备相应权限后才参与前台路由和站点地图，直访时服务端输出页面标题、摘要和规范地址。

### 时序、配额和恢复

一次调用只启动一个独立执行器进程。主服务向子进程传递模块和有界输入，清除继承环境，子进程通过 Wasmi 实例化并执行，没有注册宿主函数。完成时退出，超时或任务被取消时由父进程终止并回收。主服务最多同时调度 3 个执行器，每个插件同时只有 1 次调用。Linux 使用 `RLIMIT_AS` 限制每个执行器的地址空间至 256 MiB，`RLIMIT_CPU` 限制 CPU 总时间，并通过 `ITIMER_PROF` 限制每次 CPU 时间。Windows 开发环境仍有 Wasm 配额和执行超时，未设置 Linux 进程级限制。

| 配额 | 可申请范围 |
| --- | --- |
| `memoryMiB` | 1 到 64 MiB 线性内存。最多 1 个实例、1 个内存、1 张表和 2048 个表元素。 |
| `cpuMillisPerSecond` | 1 到 500。调度间隔至少 1 秒。每毫秒另设 10000 单位 Wasmi fuel，计算量和真实 CPU 时间分别计量。 |
| `timeoutMs` | 1 到 3000 毫秒。宿主等待执行器的最长时间。 |
| `concurrency`、`queue` | 单插件并发固定为 1，可等待 0 到 64 个额外事件。 |
| `storageKiB` | 0 到 512 KiB，以 JSON 字节计。带读取权限时请预留输入空间，包含配置和事件字段后的请求仍不得超过 64 KiB。 |

默认使用 SQLite 或 MySQL 的事务记录启用状态、队列、租约、处理结果和版本。插件状态直接查库，不经过站点 Redis 或内存缓存。每个数据库最多保留 32 个插件。站点内容事务完成后唤醒后台任务，每秒还会检查定时发布和撤稿。插件只消费公开状态变化，同一篇文章在两次检查间多次切换可能被合并。该通知机制适合驱动展示和状态同步，不应作为审计日志。

同一插件顺序处理事件，队列满时等待后续检查。重复检查不会因同一公开状态重复计数。重试保留事件 ID、更换请求 ID，延迟按连续失败次数增长，最长 32 秒。插件存储变更与事件出队在同一个事务提交。仅当前租约的执行结果能提交，停用、换版或配置切换会撤销原租约。连续失败达到阈值时自动暂停并同步暂停依赖它的插件。后台保留最近 12 次摘要，包括耗时、成功状态、失败原因以及成功调用的线性内存大小和 fuel。线性内存指标不能用作进程总内存指标。

### 升级、回退和卸载

1. 上传同 ID、同发布者、更高版本的插件。预检报告会列出新增权限。逐项核对并重新授权。
2. 数据版本不变时保留设置和私有存储。跨版本时要求数据版本恰好增加 1，并明确迁移映射。例如 `{"from":1,"renameSettings":{"limit":"size"},"renameStorage":{}}`。空映射用于显式声明保持原有键。重命名不得覆盖已存在的键，校验失败会停止升级。
3. 宿主先在独立副本验证设置、存储、依赖、处理器和资源，再在事务中切换。保留上一版程序、配置、授权及其私有数据。切换事务中断时保留原组合。
4. `rollback` 恢复上一个组合并保持停用。恢复后检查配置，再手动启用。新版运行后新增的私有数据不会合到旧版。
5. `disable` 停用并清除待执行任务，保留配置。`uninstall` 要求已停用，移除程序和上版备份，保留设置和私有数据。永久删除需使用 `{"action":"purge","confirm":"example.cat"}`，确认值必须等于目标插件 ID。插件卸载不会删除文章。

### 运维演练

发现异常时可设置 `CMS_PLUGIN_SAFE_MODE=1` 并重启 API 服务。恢复模式下不运行插件调度，公开扩展为空，禁止安装与启用。使用核心后台检查最近异常，先停用依赖插件，再停用或回退故障插件。确认首页、文章阅读和后台发文正常后，移除环境变量并重启，按依赖顺序逐个启用。

生产环境建议使用非 root 容器、只读根目录、`--cap-drop ALL`、`--security-opt no-new-privileges`、内存及 CPU 限额，并挂载供 UID 10001 读写的 `/data`。每个容器应为 CMS、数据库连接和基础缓存留出预算。宿主的 CPU、内存与操作系统由站内多个进程共享。此处使用独立进程和无导入 Wasm，未为每个插件创建一套独立虚拟机或容器。

在仓库根目录运行以下测试。MySQL 版本必须指向空白、可丢弃的测试数据库，使用 `CMS_PLUGIN_TEST_MYSQL_URL` 提供连接串。

```sh
cargo test --locked --manifest-path services/cms/Cargo.toml plugins::
cargo test --locked --manifest-path services/cms/Cargo.toml plugins::tests::upgrade_and_restore_mysql -- --ignored
```

测试覆盖事务回退、设置迁移、依赖冲突、权限、挂件停用、iframe、真实子进程、发布和撤回、Wasm 资源超限、执行超时、子进程异常退出和后续正常插件调用。部署前请用实际服务器规格和站点内容复核并发和延迟。
