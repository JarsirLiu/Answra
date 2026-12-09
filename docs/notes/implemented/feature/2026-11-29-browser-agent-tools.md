# Note：浏览器操作改为 Agent 工具调用（切片 3 + 4）

状态：已实施

> 本 Note 自包含。它**推翻** [内嵌浏览器浮窗面板](../../proposed/feature/2026-11-29-embedded-browser-panel.md) 与 [切片 2](../../proposed/feature/2026-11-29-browser-slice-tabs-and-readonly-snapshot.md) 中「浏览器不是 Agent 工具」「高风险动作要用户确认」「输出文本摘要走单向帧」三条决定。先读本 Note 再动代码。

> 补充（2026-12-02）：本 Note 设计的 profile 授权在实施后并未真正生效——`createConversationBots` 经 `bots/registry` 装配时丢掉了宿主注入的 `BROWSER_CHAT_PROFILE`，desktop 会话实际拿不到 `browser.js`。已在[修复 Bot 装配层丢弃宿主注入的 profile](../bug-fix/2026-12-02-browser-profile-dropped-in-bot-registry.md) 修复；实机验证 desktop 浏览器工具时以修复后的代码为准。

## 问题

切片 2 已交付多标签、`WebContentsView` 与有界只读快照，但 AI 仍完全碰不到浏览器。原方案规定浏览器不是 Agent 工具、动作走单向 `browser-context`/`browser-action` 帧、对话里只有文本摘要、高风险动作需确认卡。

用户明确纠正了三点：

1. **不要文字摘要**。「AI 操作浏览器，只是工具调用在操作」——用户期待的是和普通工具一样看到 tool-call / tool-result 卡片，而不是模型写一段描述。
2. **不做审批**。「可以操作，但是目前我不想审批」——不引入确认卡、不引入 origin 白名单交互。
3. **步数控制参考 ZCode**——ZCode 没有「每轮最多 N 个浏览器动作」的硬数字，而是靠分层超时、输出预算和「每个观察周期最多一个状态变更动作」的 guidance 约束。

同时要求对齐 ZCode 的操作形态：模型通过一个工具拿到 DOM 快照作为观察，再发动作；动作结果回灌为下一次观察。本 Note 记录这次决策翻转及实施边界。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/browser.ts`：浏览器工具命令/结果的跨进程 DTO 与 zod schema（`BrowserExecuteCommand` / `BrowserExecuteResult`）。
  - `apps/agent/src/worker/protocol.ts`：新增窄反向请求对——`AgentFrame.browser-execute`（agent → desktop）与 `AgentCommand.browser-execute-result`（desktop → agent）。**不是**通用 RPC，也不复用 `token-request`。
  - `apps/agent/src/core/tool/ids.ts`、`names.ts`：新增浏览器工具静态 ID 与模型可见工具名。
  - `apps/agent/src/browser/tools/`（新增）：领域专属工具实现（snapshot / navigate / click / fill），结果格式化为模型可见的 DOM 快照文本。
  - `apps/agent/src/browser/transport/`（新增）：把 `BrowserExecutionPort` 接到 worker 帧的窄适配器，含 pending 表与超时。
  - `apps/agent/src/browser/ports/browserExecutionPort.ts`：扩展 `click` / `fill`；保留 `listTabs` / `navigate` / `snapshot`。
  - `apps/agent/src/browser/testing/fakeBrowserExecutionPort.ts`：fake 支持 click/fill。
  - `apps/agent/src/host.ts`：接线端口适配器、注册工具、路由 `browser-execute-result`。
  - `apps/agent/src/bots/general/profile.ts`：通用 profile 授权浏览器工具并给出使用 guidance；不改 ToolRegistry 的通用语义。
  - `apps/desktop/src/main/agent/agentWorkerHost.ts`、`agentService.ts`：处理 `browser-execute` 帧并回 `browser-execute-result`。
  - `apps/desktop/src/main/browser/session/browserSession.ts`：用 CDP 实现 click/fill（受控脚本，按快照 ref 定位），保留单 flight 与导航前 detach。
  - `apps/desktop/src/main/conversation/workerTransport.ts`：注入桌面命令执行器。
- UI/进程/协议/持久化表面：不新增 renderer 频道、不改 `BrowserWindowState`、不改 transcript 条目种类、不改 worker 的 durable/live 帧。工具事实走既有 `tool-call`/`tool-result` 条目与 `tool-presentation` 卡片。
- 相关 Note：
  - [总提案](../../proposed/feature/2026-11-29-embedded-browser-panel.md)（本 Note 覆盖其工具与审批条款）
  - [切片 2](../../proposed/feature/2026-11-29-browser-slice-tabs-and-readonly-snapshot.md)
  - [Agent 工具系统基础](../../implemented/architecture/2026-11-09-agent-tool-system-foundation.md)
  - [工具调用 UI 架构](../../implemented/architecture/2026-11-09-tool-call-ui-architecture.md)
  - [逐次模型请求](../../proposed/architecture/2026-11-24-project-controlled-model-request-loop.md)
  - ZCode 参考：`D:\apps\ZCode\docs\browser-use\browser-use-plugin-runtime-boundary.md`、`2026-07-10-browser-use-spec.md`

## 影响表面

- **用户行为**：在对话里让 AI 操作浏览器；对话出现 `tool-call` / `tool-result` 卡片，没有单独的「AI 摘要」文本段落。工具调用的页面变化实时发生在浏览器浮窗里；用户可像普通工具一样取消 Turn。
- **Agent 行为**：通用 profile 获得四个浏览器工具。模型先 `browser.snapshot` 得到有界 DOM（标题、可见文本、`e1..eN` 元素 ref），再 `browser.navigate` / `browser.click` / `browser.fill`；每个动作的结果都附带一份新快照作为下一次观察。沿用现有 Turn/Step 循环，不新造动作循环；2026-12-09 起工具步数上限已移除。
- **不触及**：不引入审批卡、不引入 origin 白名单交互、不导入 Chrome cookie/localStorage、不控制用户真实 Chrome、不加 Playwright、不升级 Electron、不改 CLI/移动端浏览器能力。
- **隐私**：快照只来自自有 `WebContentsView`，不请求第三方 favicon/DOM 服务；页面文本按不可信数据处理，不赋予指令权限。

## 决定

1. **浏览器操作是 Agent 工具**，在 agent 进程执行工具语义（输入校验、ref 校验、快照格式化、输出预算）。这推翻原「不是工具」的决定，因为用户明确要求「只是工具调用在操作」。仍不注册 `web.*` 之外的通用 JS REPL 工具，避免把 agent 变成任意脚本执行器。
2. **工具集先做四个**：`browser.snapshot`（观察）、`browser.navigate`（网址）、`browser.click`（按 ref 点击）、`browser.fill`（按 ref 填写）。不做 `evaluate`、截图、tab 管理、坐标点击；这些需要另立 Note。
3. **desktop 只提供平台原语**：Electron debugger 只在主进程可用，因此新增**窄反向请求** `browser-execute` / `browser-execute-result`，只承载上述四种命令的结构化 DTO。它不是通用反向 RPC：工具语义、校验、预算全在 agent，desktop 只做 `Runtime.evaluate` 受控脚本与结果回传。这取代原 Note 中「不新增反向请求帧」的条款，仅限浏览器能力，不得泛化。
4. **不做审批**：用户明确不要。所有工具调用在 Turn 内即时执行；风险由「用户主动在对话里发起」「可见 tool-call 卡片」「可取消 Turn」「http(s) 白名单（`parseBrowserUrl`）」「ref 格式与值长度校验」「快照只当数据」共同约束。origin 白名单与确认卡延后，需要时另立 Note。
5. **步数控制参考 ZCode**：不设「每轮 N 个浏览器动作」的硬数字，也不设全局工具步上限（2026-12-09 起）；工具 prompt 采用 ZCode 的观察周期 guidance——「一个观察周期最多一个状态变更动作；动作后先重新 snapshot，再决定下一步；失败不要重试同一 ref，先重新 snapshot」。超时与输出预算由工具的 `ToolMetadata` 与既有执行器承担。
6. **工具结果就是观察**：`snapshot` / `navigate` / `click` / `fill` 的 `modelContent` 都包含同一份规范化快照文本，模型不需要发起额外工具就能看到动作后果。不生成截图，不写轮尾截图到对话。
7. **授权方式**：浏览器工具加入通用 chat profile 的 `ToolId[]`，并配 system guidance「只有用户明确要求操作浏览器时才调用」。不新增 Bot、不改 renderer 注入面。
8. **快照 ref 仍是 `e1..eN`**：由 agent 的 `buildBrowserPageSnapshot` 稳定分配；desktop 点击时按同一套选择器与可见性规则重现第 N 个元素并校验标签，页面已变化则拒绝执行，避免误点。

## 曾考虑的替代方案

- **保留原单向 `browser-context` / `browser-action` + 文本摘要**：舍弃。用户明确不要文字摘要，且要求工具调用形态；单向帧方案没有 tool-call 卡片，与用户预期冲突。
- **照搬 ZCode 的 `node_repl` JS 工具 + browser-use 插件对象图**：舍弃。需要 JS REPL 子进程、插件门控、browser-client 对象图与整套 skill/docs，规模远超本仓库当前需要；仓库也明确不引入独立 Node sidecar。保留其核心思路（快照观察、动作后重新观察、分层预算），用四个专用工具表达。
- **把工具实现放在 desktop 主进程**：舍弃。`AGENTS.md` 规定 Agent 工具在 Agent 进程执行、desktop 不代执行；本方案让 desktop 只提供 CDP 原语，工具语义留在 agent。
- **新增独立「浏览器 Bot」并让用户切换**：舍弃。多一次用户操作且要改 Bot 发现/投影；通用 profile 授权 + 明确 guidance 已能满足「让 AI 操作浏览器」。若以后需要隔离上下文，另立 Note。
- **给每个动作做用户确认卡**：舍弃。用户明确不要审批；且按 ZCode，确认卡属于权限策略而非浏览器能力本身。
- **用坐标 / XPath / CSS selector 定位元素**：舍弃。页面一变就失效；沿用 `e1..eN` ref + 执行前标签校验。

## 验收标准

- 可观察结果：
  - 用户在对话里要求 AI 操作浏览器（如「打开必应搜索 Answra 并点第一条结果」），对话出现浏览器工具的 tool-call / tool-result 卡片，没有额外文字摘要段落。
  - `browser.snapshot` 结果含标题、URL、可见文本与元素 ref；`click`/`fill`/`navigate` 结果含动作后的新快照，页面变化在浏览器浮窗可见。
  - 用户点停止可取消 Turn；取消后不再执行后续工具。
  - 无效 ref、非 http(s) 地址、超长输入返回明确工具错误，不是静默失败。
- 自动化验证：
  - worker 协议往返：`browser-execute` 帧携带四种命令、`browser-execute-result` 正确配对；未知命令 fail-closed；超时与取消收敛。
  - 工具单测：输入校验（ref 格式、URL、长度）、快照格式化、输出预算、动作后快照；fake port 覆盖 click/fill。
  - `browserSession` 单测：click/fill 按 ref 定位、标签不匹配拒绝、导航前 detach、destroyed 不 rebind。
  - profile 测试：浏览器工具只在通用 profile 授权，工具名不与既有工具冲突。
  - 架构检查与 typecheck、vitest 全绿；Notes 检查通过。
- 需要的实机验证：
  - Windows 11 + Electron 35.0.0：真实页面（必应/DeepSeek）上 snapshot → click → fill → navigate；中文 IME；取消 Turn；关闭被工具碰过的标签不崩溃。

## 后果与防回退

- 浏览器工具 ID / 模型工具名只在 `core/tool/ids.ts`、`names.ts` 定义；新增动作必须同时扩 `browserExecuteCommandSchema`、端口适配器、`browserSession.execute` 与测试，不能绕过 schema 直接塞 CDP 方法。
- profile 授权是宿主能力驱动的：只有 desktop 注入了浏览器工具，Chat Bot 才用 `BROWSER_CHAT_PROFILE`；测试与 CLI 仍用普通 `general-chat`。不要为了「方便」把浏览器工具塞回通用 profile——那会让没有端口的宿主在 `authorize` 处 fail-fast。
- `browser-execute` 是窄反向请求，不得泛化成通用反向 RPC；任何新增命令都要在 schema 里冻结并在 desktop 侧复核。
- 不做审批是用户明确决定；若要恢复审批，必须另立 Note 并同时改工具元数据、UI 卡片与权限策略，不能偷偷加回确认卡。
- ref 校验只降低误点概率，不保证页面未变；动作失败必须提示模型重新 snapshot，禁止自动重试同一 ref。

## 验证

- 自动化已通过：shared 14 个相关用例（命令/结果 schema 往返、非 http(s) 与任意 CDP 方法拒绝）；agent 55 个相关用例（端口适配器 id 配对/超时/取消、四个工具的校验与快照格式化、host 不把 `browser-execute-result` 当请求应答、fake port 的 click/fill）；desktop 25 个相关用例（`browserSession.execute` 的 schema 门禁、ref 复核、动作失败、导航校验、列表/快照）。
- 类型与门禁：shared / agent / desktop main / desktop preload typecheck、biome、tokens / architecture / notes 提示检查通过。
- 实机待验证：Windows 11 + Electron 35.0.0，在对话里让 AI 完成 snapshot → click → fill → navigate 的完整链路，并观察 tool-call 卡片、取消 Turn 与关闭被工具碰过的标签。自动化只能证明契约与状态机，页面真实交互仍需用户操作确认。

## 风险

- 页面文本不可信，存在提示词注入；无审批是用户明确接受的代价。缓解：工具结果只当数据、http(s) 校验、ref 与长度校验、可取消、tool-call 可见。
- `browser-execute` 是新增反向请求，虽刻意收窄，仍是新的跨进程通道；必须严格限定四种 DTO，禁止模型传任意 CDP 方法或脚本。
- CDP 生命周期竞态仍是最大风险：单 flight、导航前 detach、destroyed 清引用、不盲目 rebind；工具执行必须串行。
- ref 定位依赖页面未变化；执行前标签校验只能降低误点概率，不能消除；失败时提示模型重新 snapshot，禁止重试同一 ref。
- 不设硬动作数上限意味着模型可能长时间循环；2026-12-09 起已无 `MAX_TOOL_STEPS` 兜底，只能依赖用户取消、上下文压缩与工具超时，需在实机验证中观察。
