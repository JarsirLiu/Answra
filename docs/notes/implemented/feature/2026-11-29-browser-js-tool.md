# Note：浏览器改为单一 JS 工具（换掉四个固定工具）

状态：已实施

> 本 Note **推翻** [浏览器操作改为 Agent 工具调用（切片 3 + 4）](./2026-11-29-browser-agent-tools.md) 中「工具集先做四个」的决定，保留其「浏览器操作是 Agent 工具 / 不做审批 / desktop 只提供平台原语」三条。先读本 Note 再动浏览器工具代码。

## 问题

切片 3 + 4 交付了四个工具（BrowserSnapshot / Navigate / Click / Fill），模型能操作页面，但能力上限很低：观察是 `innerText` 级别，不能等待、不能选择下拉、不能按键、不能截图、不能读结构化页面。用户评价「很水」，要求对齐 ZCode / opencode 的做法。

调研两者后发现共同点：**它们给模型的都只有一个工具**。ZCode 是 `mcp__node_repl__js`，浏览器能力是 JS 里的 `agent.browsers` 对象图；opencode 是 Code Mode 的 `code`，浏览器能力是 JS 里的 `tools.browser.*` 约 35 个操作。那一堆操作不是 LLM 工具定义，而是单个工具内部可调用的函数。用户同时明确「写 JS 不是问题，模型越强大越不需要考虑 JS 问题」。

因此问题变成：如何用**一个**工具，在模型少量书写的前提下，提供接近两者的浏览器能力，并给出足够的安全保障。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/browser.ts`：在冻结命令集里新增 `evaluate`、`screenshot`，扩展 `BrowserExecuteResult` 的截图与求值 DTO。
  - `apps/agent/src/worker/protocol.ts`：继续复用 `browser-execute` / `browser-execute-result` 窄反向帧，不新增帧类型。
  - `apps/agent/src/browser/`：新增单一工具 `BrowserJS`；新增一次性 Worker + `vm` 沙盒运行器；新增注入的 `browser` helper 对象；端口适配器与 fake port 支持 evaluate / screenshot。
  - `apps/agent/src/core/tool/ids.ts`、`names.ts`：用 `browser.js` / `BrowserJS` 替换四个旧工具 ID 与名字。
  - `apps/agent/src/core/agent/browserScreenshots.ts`、`providerStepRunner.ts`：进程内截图临时队列，在 provider 请求前把图片 part 注入到 `messages`，不写入 transcript、不新增 `AgentModelRequest` 字段。
  - `apps/agent/src/bots/general/profile.ts`：profile 只授权 `browser.js`，guidance 改成「一个观察周期、一个状态变更动作」。
  - `apps/desktop/src/main/browser/session/browserSession.ts`：用 CDP `Runtime.evaluate`（awaitPromise / returnByValue）与 `Page.captureScreenshot` 实现 evaluate / screenshot。
  - `apps/desktop/src/main/browser/cdp/`：新增受控求值脚本与截图编码辅助。
- UI/进程/协议/持久化表面：不新增 renderer 频道、不改 `BrowserWindowState`、不改 transcript 条目种类。工具事实仍走既有 `tool-call` / `tool-result` 卡片；截图不落 transcript，只在下一次模型请求的图片 part 里短暂出现。
- 相关 Note：
  - [四个固定工具版本](./2026-11-29-browser-agent-tools.md)（本 Note 覆盖其「四个工具」条款）
  - [总提案](../../proposed/feature/2026-11-29-embedded-browser-panel.md)
  - [切片 2](../../proposed/feature/2026-11-29-browser-slice-tabs-and-readonly-snapshot.md)
  - ZCode 参考：`D:\apps\ZCode\apps\zcode-cli\packages\node-repl-host\src\server.ts`（一次性 Worker，每次调用销毁 session）
  - opencode 参考：`D:\apps\opencode\packages\plugin-browser\src\rpc.ts`、`packages\gui-plugins\src\browser\chromium.ts`

## 影响表面

- **用户行为**：对话里让 AI 操作浏览器时只出现一张 `BrowserJS` 工具卡片，卡片里是模型写的 JS 与结果；用户可看到页面变化、可取消 Turn。截图作为图片直接进模型，对话里不额外落一条图片消息。
- **Agent 行为**：模型在一个工具调用里写少量 JS，通过注入的 `browser` helper（tabs / open / close / focus / snapshot / screenshot / evaluate / click / fill / wait）完成整个观察—动作周期；helper 未覆盖的怪异页面落到 `browser.evaluate(任意页面 JS)`。沿用 Turn/Step 循环，不新造动作循环；2026-12-09 起工具步数上限已移除。
- **不触及**：不引入审批卡、不导入 Chrome cookie/localStorage、不控制用户真实 Chrome、不加 Playwright、不升级 Electron、不新增独立 Node sidecar（Worker 是线程，不是进程）、不改 CLI/移动端浏览器能力。
- **隐私**：页面文本、截图、求值结果都只来自自有 `WebContentsView`，按不可信数据处理。

## 决定

1. **只注册一个浏览器工具** `BrowserJS`，输入 `{ code }`。删除 `BrowserSnapshot` / `BrowserNavigate` / `BrowserClick` / `BrowserFill` 四个工具定义。工具定义数量从 4 降到 1，模型上下文里的工具目录不增加。
2. **JS 在一次性 Worker 里跑**：每次工具调用新建一个 `node:worker_threads` Worker，内部用 `node:vm` 创建只注入 `browser` 的上下文执行模型代码；调用结束（或超时/取消）即 `worker.terminate()`。不复用 REPL session，不留跨调用状态。Worker 是线程，不是进程，不违反「不引入独立 Node sidecar」。
3. **注入小对象图而非 browser-use 那套**：`browser` 只有 `tabs / open / close / focus / snapshot / screenshot / evaluate / click / fill / wait`，全部映射到冻结命令集，不接受任意 CDP 方法。模型写典型任务只需 6-8 行。
4. **页面操作与观察**：`browser.evaluate(script)` 走 CDP `Runtime.evaluate`（`awaitPromise: true`, `returnByValue: true`），脚本在页面上下文执行，拿不到 Node 能力。`browser.snapshot` 返回有界结构化观察（标题、URL、可见文本、`@eN` ref），供后续定位。`browser.screenshot` 返回图片；截图显式指定 tabId，不传则取活动标签。
5. **截图进模型在 provider 请求构造时注入**：AI SDK v6 的 `tool-result` 只支持 text/json，不带图片；因此把工具结果里的截图暂存到进程内 `browserScreenshots` 队列，在 `ProviderStepRunner` 发起 provider 请求前作为 `user` 消息的图片 part 注入 `messages`，取走即清空。transcript / UI 不新增图片条目。
6. **不做审批**：沿用上一 Note 的用户决定。安全由沙盒、冻结命令面、参数校验、输出预算、可取消 Turn、tool-call 可见性、不可信数据约定共同承担；真实副作用（购买/发送/删除）只在 system guidance 里提醒先问用户，不做确认卡。
7. **不设每轮动作硬上限**：不设工具步数上限，沿用观察周期 guidance，不新增浏览器专属步数预算；单次 Worker 执行有 30s 硬超时作为资源兜底，2026-12-09 起也不再依赖 `MAX_TOOL_STEPS`。

## 曾考虑的替代方案

- **保留四个固定工具**：舍弃。能力低（无等待/选择/按键/截图/结构化观察），且四个工具定义占用上下文；用户明确评价「很水」。
- **在 agent 主进程用 `vm` 直接跑模型 JS，不开 Worker**：舍弃。同步死循环能用 `vm` timeout 兜住，但异步跑飞（`while(true) await ...`）在 Promise.race 返回后仍会占用 agent 主进程；Worker 可 `terminate()` 硬杀，是「一定的安全保障」的必要条件。
- **照搬 ZCode 的 Node REPL 子进程 + browser-use 对象图**：舍弃。要 REPL 进程、插件门控、完整对象图和 skill/docs，规模远超需要；仓库明确不引入独立 Node sidecar。保留其「一次性执行、每次干净环境」的思路，但用线程级 Worker 实现。
- **照搬 opencode 的 35 个 Code Mode 操作**：舍弃。要 35 个 schema + 35 个 desktop 实现 + 权限 attach + skill 文档；本方案用一个工具内的 helper 覆盖高频能力，Eval 兜住长尾。
- **把 JS 放进页面上下文并注入 `window.answraBrowser`**：舍弃。任意页面都能拿到截图/标签能力，安全面过大；模型代码与 helper 通过 CDP 间接通信也更绕。
- **截图只存文件路径、模型看图靠用户**：舍弃。用户要求 AI 能直接看浏览器截图；用图片 part 注入解决 AI SDK 的限制。

## 验收标准

- 可观察结果：
  - 对话里让 AI 操作浏览器，只出现一张 `BrowserJS` 工具卡片（JS + 结果），没有文字摘要、没有审批卡。
  - 模型能从 `browser.tabs()` 拿到标签列表并显式选择 tabId 截图/操作；`browser.screenshot(id)` 的图片进入下一次模型请求，模型能据此继续判断。
  - 取消 Turn 能终止正在跑的 Worker；超时后 Worker 被 terminate，不遗留跑飞代码。
  - 非法 tabId、非 http(s) URL、超长脚本、未知 helper 方法都返回明确工具错误，不静默失败。
- 自动化验证：
  - shared：evaluate / screenshot 命令与结果 schema 往返；拒绝任意 CDP 方法、非 http(s) 地址、超长脚本。
  - agent：Worker 沙盒注入面（无 `require`/`process`/`fetch`）、死循环硬超时、结果序列化；`browser` helper 映射到冻结命令；图片注入到模型请求且不污染 transcript；fake port 覆盖 evaluate / screenshot。
  - desktop：`browserSession.execute` 的 evaluate / screenshot 分支、tabId 校验、截图字节上限。
  - 全量 typecheck、biome、vitest、tokens / architecture / notes 检查通过。
- 需要的实机验证：
  - Windows 11 + Electron 35.0.0：必应搜索、多标签切换、下拉选择、按键提交、截图读图、取消 Turn、关闭被工具碰过的标签。

## 后果与防回退

- `browser.js` 的工具 ID / 名字只在 `core/tool/ids.ts`、`names.ts` 定义。新增 helper 必须同时扩 schema、worker 注入对象、端口适配器、`browserSession.execute` 与测试，不能绕过 schema 传任意 CDP 方法。
- profile 只授权 `browser.js`；测试与 CLI 不注入浏览器端口时仍用普通 `general-chat`，不要为了「方便」把浏览器工具塞回默认 profile。
- `browser-execute` 仍是窄反向请求，不得泛化成通用反向 RPC。
- `browser.evaluate(script)` 是任意页面 JS，但仅限页面沙盒；禁止在 helper 里把 Node 能力（文件、进程、原生网络）透给模型代码。
- 截图注入只在 provider 请求层，禁止写入 transcript 或 durable 事件；否则会撑爆历史并泄漏页面内容。
- 不做审批是用户明确决定；要恢复审批必须另立 Note，同时改工具元数据、UI 卡片与权限策略。
- 模型代码里挂 `window` 的 helper 只在当前文档存活，导航后失效；guidance 要明确「导航后重新定义 helper，不要假设还在」。

## 验证

- 自动化（2026-11-29，本地 `pnpm.cmd verify` 全绿）：
  - `packages/shared`：9 个文件 / 92 例通过，覆盖 evaluate / screenshot 命令与结果 schema 往返、拒绝任意 CDP 方法与非 http(s) URL、超长脚本。
  - `apps/agent`：120 个文件 / 915 例通过。新增 `browserJsTool.test.ts`（5 例：空代码与缺 worker 拒绝、单次运行格式化、唯一工具注册、截图收集、截图队列上限）、`browserJsSandbox.test.ts`（7 例：无 `require`/`process`/`fetch`/`Buffer`、`Function`/`eval` 被禁用、受控 timer 可用、无 return 时用最后一次 helper 结果、空结果兜底文本、同步死循环 5s 内被 terminate、未知 helper 明确报错、helper 映射与截图收集），并在 `providerStepRunner.test.ts` 增加一例证明截图在 context 准备之后注入 `messages`、不写进事件、取走即清空。
  - `apps/desktop`：62 个文件 / 447 例通过，覆盖 `browserSession.execute` 的 evaluate / screenshot 分支、tabId 校验、截图字节上限。
  - 其余包测试、`ui` typecheck、biome、`tokens:check`、`architecture:check`、`profiles:check`、`notes:check` 均通过。
- 实机验证：用户在 Windows 11 + Electron 35.0.0 上发现 `ReferenceError: setTimeout is not defined`（见下节），已修复；其余项（必应搜索、多标签、截图读图、取消 Turn）仍待用户复验。

## 实机缺陷修复（2026-11-29）

- 症状：实机对话里 `BrowserJS` 连续失败，报 `ReferenceError: setTimeout is not defined`。模型写 `new Promise(resolve => setTimeout(resolve, ...))` 等待页面时直接挂掉，且前序操作看起来「没有产生预期效果」。
- 原因：`vm` 沙盒只注入了 `browser` 与 `console`，缺 timer 全局；模型写等待逻辑是常态，不该要求它改用 `browser.wait` 才知道怎么做。
- 决定：在 `apps/agent/src/browser/sandbox/worker.ts` 注入受控 `setTimeout` / `clearTimeout` / `setInterval` / `clearInterval`，只返回自增数字 id，不让 Node 的 `Timeout` 对象逃逸到沙盒；延迟上限 10s，仍受 Worker 30s 硬超时与取消约束。
- 验证：`apps/agent/test/browser/browserJsSandbox.test.ts` 新增一例确认四个全局可用且 `setTimeout` 回调能 resolve；agent typecheck、biome 与沙盒用例通过。

### 工具卡片输出为空（第二次实机反馈）

- 症状：工具调用卡片「输出」空白，但页面其实已打开成功；模型因此判断「页面打开似乎没有返回可见内容」。
- 原因：模型写的 JS 片段常常不写 `return`，`stringify(undefined)` 返回空串，工具结果里没有可展示内容；副作用已经发生，但模型拿不到观察，误以为失败。
- 决定：沙盒像 REPL 一样记录最后一次 helper 调用结果——显式 `return` 优先，否则退回最后一次结果；两者都没有时输出固定兜底文本，不再空串。工具描述明确提示「以 `browser.snapshot()` 收尾才会看到页面」，`return` 非必需。
- 验证：`browserJsSandbox.test.ts` 新增两例（无 return 时输出最后一次 evaluate 结果、无任何输出时给兜底文本），7 例沙盒测试全过。

## 风险

- `vm` 不是绝对安全边界；缓解是不注入任何 Node 全局、禁用 `Function`/`eval` 逃逸、Worker 硬隔离与 terminate。
- 异步跑飞代码在 terminate 前可能已产生副作用；工具结果必须提示模型「超时后重新 snapshot 再决定是否重试」。
- 页面文本、截图、求值结果不可信，存在提示词注入；按数据处理，不赋予指令权限。
- 截图注入改动了 provider 请求构造，属于跨层改动；必须证明 transcript 不变、取消后不残留图片。
- 一次工具调用里模型可能写很长的 JS；用 16k 字符上限与 30s 超时兜底。
