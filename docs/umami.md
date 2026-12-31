# Umami 访问统计

静态站、Next.js ISR 和 CMS 公开读者页使用同一套设置。默认关闭。已有的站内阅读计数、点赞、GA4 和性能监控可以继续使用。没有给原站预填统计账户或替读者作出选择。

## 站主后台

1. 在自己的 Umami 实例中创建网站，复制该网站的跟踪代码或网站 ID。可以参阅 [Umami 添加网站](https://docs.umami.is/docs/add-a-website) 与[跟踪配置](https://docs.umami.is/docs/tracker-configuration)。
2. 打开「站点设置 → 文章与订阅 → 访问统计与监控」，选中「启用 Umami 访问统计」。
3. 云版填网站 ID 即可。也可在「Umami 网站 ID」输入框粘贴完整的空 `script` 标签。后台只提取 ID、脚本地址、接收地址、域名、标签。粘贴时不执行代码，不导入其他脚本功能。请核对脚本来源，仅使用自己信任的服务。
4. 如只想统计正式域名，在「允许统计的域名」中逐个填写主机名。按需启用操作统计，再保存设置。新开的公开阅读页会使用新配置。后台本身不加载统计脚本。
5. 关闭开关并保存会暂停跟踪，先前有效的配置会保留。若还要删除公开的配置值，应从站点源设置中移除对应字段，并按站点部署方式更新。请勿把管理令牌、API 密钥或密码写入任何公开字段。

粘贴新脚本时，如果没有 `data-domains`，会保留原来的域名范围并提醒复核。只有显式提供该属性或手动编辑才会改变限制。没有提供接收地址时将清除旧代理地址。已停用的站点仍保持停用。旧配置损坏时公开端暂停统计，可在后台核对后选择「按当前值修复并保持停用」，保存并确认地址无误后再启用。

## 静态站和 ISR

在已有 `content/settings.yaml` 的 `readerServices` 内合并需要的字段。不要重复声明同一个 YAML 键，也不要整段覆盖原来的评论、订阅、监控或其他参数。下面的 ID 是格式示例，请替换为自己网站的 ID。

### Umami Cloud

```yaml
readerServices:
  umamiWebsiteId: "5bf0ee79-3015-47a9-bf83-13644f5c9bd6"
```

默认脚本为 `https://cloud.umami.is/script.js`。如果原来使用自托管实例，改用 Cloud 时也要清除旧的脚本地址和接收地址。若已显式关闭，需同时设 `umamiEnabled: true`。

### 自托管

```yaml
readerServices:
  umamiEnabled: true
  umamiWebsiteId: "5bf0ee79-3015-47a9-bf83-13644f5c9bd6"
  umamiScriptUrl: "https://stats.example.org/script.js"
  umamiDomains: "example.org,www.example.org"
  umamiTag: "public-blog"
  umamiEvents: true
```

接收端与脚本在同一位置时一般可省略 `umamiHostUrl`。如果使用同源代理，可让脚本与上报使用独立路径。下列示例要求站主先在服务器配置好对应代理，站点不会自动创建代理或安装 Umami。

```yaml
readerServices:
  umamiWebsiteId: "5bf0ee79-3015-47a9-bf83-13644f5c9bd6"
  umamiScriptUrl: "/stats/script.js"
  umamiHostUrl: "/stats"
```

普通部署下，浏览器会请求 `GET /stats/script.js`，并向 `POST /stats/api/send` 发送事件。请让这些请求到达自己的统计服务，避免被静态站回退页或 CMS 的 `/api/` 处理。接收地址填根地址或代理前缀，末尾不要再加 `/api/send`。如使用自定义内容安全策略，按实际地址核对 `script-src` 与 `connect-src`。跨域自托管还需让接收服务接受正式站点的请求。

| 字段 | 规则 |
| --- | --- |
| `umamiEnabled` | 布尔值。省略时由网站 ID 决定，设为 `false` 可暂停。 |
| `umamiWebsiteId` | Umami 网站的公开 UUID。管理 API 密钥不能填在这里。 |
| `umamiScriptUrl` | 可选。HTTPS 完整脚本地址或以单个 `/` 开始的站内路径。 |
| `umamiHostUrl` | 可选。与脚本地址遵循相同的协议限制。 |
| `umamiDomains` | 可选。英文逗号分隔的主机名，精确匹配。省略或留空时不限主机。不要带协议、端口、路径或通配符。 |
| `umamiTag` | 可选。最多 50 个英文字母、数字、点、下划线或连字符。可用于区分不同站点环境。 |
| `umamiEvents` | 默认 `false`。启用后记录下方列出的阅读操作。 |

地址不得包含账号、密码、查询串、片段或上级路径。开发时支持 HTTP 回环地址 `localhost`、`127.0.0.1`、`[::1]`。静态站改完先执行 `npm run validate:config` 和 `npm run build`，再用 `npm start` 预览。ISR 修改配置后重新构建并重启 Node 服务。CMS 导出的静态工程会带上公开设置，迁移前记得核对域名和统计归属。

## 读者的选择和上报内容

- 只有配置有效、域名匹配、读者同意且浏览器未发出 DNT 或 GPC 信号时，才会加载跟踪脚本。读者可随时在「阅读设置」取消「允许访问统计」。同一站点的其他标签页会收到撤回通知。浏览器限制存储时只在当前页面保留决定。网站 ID、统计目的地或事件范围变更后，旧配置的同意不会自动授权新配置。
- 遵循 [Umami 排除自己的访问](https://docs.umami.is/docs/exclude-my-own-visits) 设置。设置 `localStorage.setItem('umami.disabled', '1')` 后刷新页面即可排除本机访问。用 `localStorage.removeItem('umami.disabled')` 后刷新可恢复。这一选项只控制 Umami。
- 应用关闭跟踪器的自动采集，通过 [Umami 的手动跟踪接口](https://docs.umami.is/docs/tracker-functions) 发送公开路径。连续停留在同一路径时，切换锚点、搜索参数、阅读偏好不会新增浏览。完整刷新或从另一页面返回会产生新的浏览。浏览器从往返缓存恢复页面时会重新核对授权、排除和隐私信号。在其他标签页撤回后，恢复的页面不会继续发送排队记录。
- 事件使用公开路径、匹配到的文章或独立页标题，其他页面使用页面类型。还会包含网站 ID、主机、语言、屏幕尺寸及可选标签。内部来源仅保留公开路径，外部来源只保留源站。查询、锚点、订阅链接、账号页、管理页、API 路径、复制内容和搜索词不纳入事件正文。请勿将隐私数据放在公开路径和标题中。统计服务仍能看到普通网络连接信息，需按实际部署向读者说明。
- 若接收端与博客同源，授权后页面使用 `no-referrer` 策略，避免同源上报的 HTTP 请求头携带查询串。此策略也会影响当前文档发起的其他请求和外链跳转。代理和第三方脚本应按实际部署核对，避免另行记录原始地址。
- 可选操作包括 `copy-code`、`copy-heading`、`copy-link`、`share-article`、`print-article`、`print-collection`、`download-epub`、`download-collection`、`play-audio`、`play-video`。按钮按点击计数，媒体在 `play` 后首次实际收到 `playing` 时记一次，等待、失败及同一次播放中的缓冲恢复不重复计数。点击下载或分享无法证明读者最终完成了保存或分享。
- 站内互动、第三方评论、GA4 与 Umami 各有自己的统计口径。不要把多个平台的浏览量相加当作唯一访客数。本站不调用 Umami 管理 API，不自动启用会话回放、用户识别或自定义内容采集。数据报表在自己的 Umami 控制台查看。

## 验收与排查

1. 先在测试站和测试 ID 上验证。用干净的浏览器上下文打开文章，确认同意前没有跟踪脚本和收集请求。选择「同意统计」后检查脚本只加载一次，打开首页再返回文章，核对浏览记录和实际标题。
2. 确认后台或账号页没有统计请求。开启操作统计后试一次复制和一次播放，检查事件里没有代码、文章正文或查询串。撤回后再导航确认停止上报。
3. 脚本不加载时核对域名、开关、网站 ID、浏览器隐私设置、内容安全策略和已有的手写 Umami 脚本。系统不会接管其他脚本安装。脚本加载失败不会阻塞阅读，后续导航可重试。
4. 接收接口返回成功但看不到数据时，检查 Umami 中选择的网站、日期、时区、过滤器和自动化浏览器过滤。自动化访问可能被默认过滤，参见 [Umami 环境变量](https://docs.umami.is/docs/environment-variables)。本次仅在一次性的本机实例中允许自动化浏览器计数。
5. 如需自动检查，可在独立测试副本中仅设置云版示例 ID，先启动本机静态预览。按[功能指南](roadmap-guide.md)中的 Playwright CLI 方法打开 `http://127.0.0.1:9002/search-index.json`，使用 `run-code --filename=scripts/verify-umami.browser.js`。该脚本使用新浏览器上下文，拦截云端脚本和外部请求，不向真实账户上报。实际联调范围和限制见[部署前验收报告](preflight-2026-12-31.md)。部署后的 `npm run verify:deployment` 只检查公开配置，收数仍需在测试站由浏览器和 Umami 报表共同验证。
