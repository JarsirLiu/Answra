# Note：内置浏览器补齐 www/裸域证书名不匹配的静默切换

状态：已实施

## 问题

真实会话中，内置浏览器打开 `https://www.colorect.cloud/zh` 显示“加载失败”，而同一台机器的 Edge 可以正常打开。页面区域空白，工具栏只剩一个笼统的“加载失败”。

复现与证据（2026-12-07）：

- 站点证书 SAN 只有 `DNS:colorect.cloud`，不含 `www.colorect.cloud`；`https://www.colorect.cloud/zh` 的 TLS 握手失败。
- 站点在 80 端口把 `http://www.colorect.cloud/zh` 301 到 `https://www.colorect.cloud/zh`，所以也走不通。
- Electron 直接加载得到 `did-fail-load`：`code=-200`、`ERROR: ERR_CERT_COMMON_NAME_INVALID`、`main=true`。
- 无 `www` 的 `https://colorect.cloud/zh` 正常返回 200，标题 `Answra · 个人 AI 助手`。
- Edge 用 CDP 复测：同样先出现 `certificateError ERR_CERT_COMMON_NAME_INVALID`，随后地址落到 `https://colorect.cloud/zh` 并正常渲染正文。

差异不是网络、代理或证书信任链，而是浏览器行为：Chromium 的 `SSLCommonNameMismatchHandling`（`chrome/browser/ssl/common_name_mismatch_handler.cc`）在证书主机名不匹配时，会在 `www.` 与裸域之间静默重试。该逻辑位于 Chrome/Edge 的 browser layer，Electron 只带 content layer，因此内置浏览器不会自动命中。

## 涉及范围

- `apps/desktop/src/main/browser/session/browserSession.ts`：主框架 `did-fail-load` 处理、`www` 互换重试、`waitForLoad` 的失败判定。
- `apps/desktop/test/browserSession.test.ts`：证书名不匹配、单次重试、子框架失败忽略与 `alternateWwwUrl` 的单元测试。
- 相关 Note：
  - [内置浏览器普通窗口 UI](./2026-11-29-browser-normal-window-ui.md)
  - [浏览器外壳与搜索](../feature/2026-11-29-browser-chrome-and-search.md)

## 根因

1. **Electron 不包含 Chrome 浏览器层的证书主机名补偿。** `did-fail-load` 抛出 `-200` 后，代码只把标签标成 `navigation-failed`。
2. **失败判定没有区分主框架与子框架。** 任何非 `-3` 的 `did-fail-load`（包括 iframe/资源）都会把整个标签判失败，是潜在的假失败来源。
3. **错误被压缩成一个布尔值。** `BrowserActiveTabFacts.error` 只有 `navigation-failed`，界面只能显示“加载失败”，用户无法判断是证书、DNS 还是超时。

## 决定

- 在 `browserSession` 内复刻 Chrome/Edge 的最小行为：主框架因 `ERR_CERT_COMMON_NAME_INVALID`（`-200`）失败时，若主机名可互换 `www.` 前缀，则改用另一个主机名重试一次。
- 只互换 `www.` 前缀，不猜测其他子域；不处理 IP、单标签主机与非 `http(s)` 协议。
- 每次用户导航/前进/后退/刷新都重置“已尝试”标记；同一次导航最多重试一次，避免两个主机都证书无效时来回循环。重试仍失败则照常标记 `navigation-failed`。
- `did-fail-load` 只对主框架判失败；子框架失败不再污染标签状态。
- 工具 `navigate` 的 `waitForLoad` 跳过被本次重试接住的原始失败，等待重试结果；重试失败或超时才返回 `navigation-failed`。
- 不静默忽略证书错误，也不加全局 `--ignore-certificate-errors`；只在“另一个主机名有自己的有效证书”这一 Chrome 既有语义下切换。

## 修复

- `browserSession.ts` 新增 `alternateWwwUrl(url)`：只对 `http(s)`、非 IP、非单标签主机互换 `www.` 前缀，保留路径、查询串与端口。
- `createEntry` 的 `did-fail-load` 只处理主框架：`-3`（主动取消）忽略；`-200`（`ERR_CERT_COMMON_NAME_INVALID`）时若本次导航尚未重试，则调用 `tryHostFallback` 切到另一个主机名并保留 `hostFallbackTried` 标记；其余错误直接标记失败。
- `TabEntry` 新增 `hostFallbackTried`、`hostFallbackRetrying` 与 `navigationToken`：前者防循环，中者让 `waitForLoad` 跳过被接住的原始失败，后者让旧导航迟到的 `loadURL` rejection 不覆盖新导航。
- `navigateIn` 接受 `keepHostFallback` 选项；用户导航、前进、后退、刷新都重置重试标记。
- `waitForLoad(entry)` 改为持续监听（不再 `once`）：主框架失败且 `hostFallbackRetrying` 为真时继续等待重试结果，重试失败或超时才返回 `false`。
- 新增测试覆盖两个方向切换、单次重试上限、子框架失败忽略、工具导航等待重试结果，以及 `alternateWwwUrl` 边界。

## 曾考虑的替代方案

- **设置 `certificate-error` 白名单或 `--ignore-certificate-errors`：** 舍弃。会把所有证书错误都放行，安全性远低于 Chrome 的“只换主机名再验证”。
- **直接对站点做硬编码映射：** 舍弃。内置浏览器是通用能力，不能针对某个域名写特例。
- **只在服务端修证书：** 对用户站点是正确长期修复，但内置浏览器仍会与 Edge 行为不一致；且用户无法控制所有访问的站点。两者不冲突。
- **把错误码透传到界面：** 本次先修行为；错误原因透传是独立的小改动，留待需要时再做，避免一次变更同时改协议与 UI。

## 后果与防回退

- 正面后果：证书只覆盖单侧主机名的站点在内置浏览器里与 Edge 表现一致；子框架失败不再误报整页失败。
- 代价：证书名不匹配时多一次导航；地址栏最终显示实际成功的主机名（与 Chrome 一致）。
- 防回退：
  - 不得用全局忽略证书错误的开关替代按主机名重试。
  - `did-fail-load` 必须继续忽略 `-3`（主动取消）与非主框架事件。
  - 同一次导航的重试必须受 `hostFallbackTried` 约束，不能形成 `www` ↔ 裸域循环。
  - 只允许 `www.` 前缀互换；不得扩展成任意子域猜测。
  - `waitForLoad` 必须在重试发生时继续等待，不能把原始 `-200` 直接当成工具失败。

## 验证

- `pnpm --filter @answra/desktop exec vitest run test/browserSession.test.ts`：21 个测试通过。
  - 新增 `www` → 裸域、裸域 → `www` 两个方向的重试。
  - 新增“只重试一次，两个主机都失败则报错”。
  - 新增子框架 `did-fail-load` 不影响标签状态。
  - 新增 `alternateWwwUrl` 对查询串/端口保留与非 http(s)、IP、单标签主机的拒绝。
- `pnpm --filter @answra/desktop typecheck`：通过。
- 真实站点复测（2026-12-07）：`https://www.colorect.cloud/zh` 在 Electron 中 `-200`，`https://colorect.cloud/zh` 返回 200；Edge CDP 显示同一跳转路径。
