# Note：对话作为超级入口与桌面操控

状态：提案

> 进度：2026-12-17 桌面操控已改为纯屏幕坐标输入（只绑定 `displayId`，键盘发给当前系统键盘焦点，不按窗口目标/前台拦截），详见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../../implemented/simplification/2026-12-17-computer-use-generic-screen-input.md)。

## 问题

Answra 的“对话”入口已经具备通用 Bot（`conversation.general` / 通用助手），profile 授权了工作区读写、glob/grep、编辑、执行命令、联网检索与 MCP 工具，写代码所需的大部分能力实际已经存在。但用户真正想要的“超级入口”还缺少两块关键能力：

1. **操作电脑**：模型目前看不到当前活动窗口与桌面屏幕，也不能移动鼠标、点击、键入、发送快捷键或启动应用，无法完成跨应用任务。
2. **用语音驱动对话**：仓库已有可复用的 VAD/ASR/TTS、回声门控与打断管线（`VoiceSession`），但当前只接入了面试领域（`rehearsal` / `assist` / `intake`），对话域没有 target，也无法用语音“说一句就让它去操作”。

同时，桌面操控的风险显著高于浏览器工具：一次误点击或误输入可能直接改动用户正在使用的应用。共享 schema 与 UI 中已有 `tool-approval-request`、`awaiting-approval`、`denied` 等词汇，但运行时还没有审批请求—响应链路，不能假设“已经有确认流程可以复用”。

本提案在不新增第二个 Bot、不把工具逻辑搬进 desktop、不复制语音管线的约束下，定义“对话作为超级入口”的落地边界、长期模块目录架构与分阶段计划。桌面执行首期优先 Windows，已确认。

## 涉及范围

- 代码/模块：
  - [`apps/agent/src/bots/general/profile.ts`](../../../../apps/agent/src/bots/general/profile.ts)：单一通用 Bot 的工具授权与提示词；按宿主静态能力标志组合可选工具组
  - [`apps/agent/src/bots/general/bot.ts`](../../../../apps/agent/src/bots/general/bot.ts)、[`apps/agent/src/host.ts`](../../../../apps/agent/src/host.ts)：宿主注入桌面能力时装配 profile 与工具，避免重演“Bot 装配层丢弃宿主注入 profile”的缺陷（见[浏览器 profile 被丢弃的修复](../../implemented/bug-fix/2026-12-02-browser-profile-dropped-in-bot-registry.md)）
  - [`apps/agent/src/worker/protocol.ts`](../../../../apps/agent/src/worker/protocol.ts)：新增窄反向能力请求/响应帧，形态对齐现有 `browser-execute`
  - [`apps/desktop/src/main/agent/agentWorkerHost.ts`](../../../../apps/desktop/src/main/agent/agentWorkerHost.ts)、[`apps/desktop/src/main/agent/agentService.ts`](../../../../apps/desktop/src/main/agent/agentService.ts)：main 侧反向帧分发与依赖注入
  - 新增 `packages/shared/src/schema/computer.ts`：桌面观察/动作命令与结果的跨进程 DTO 和 zod schema
  - 新增 `apps/agent/src/computer/`：Agent 侧 computer-use 工具能力模块（工具、端口、结果格式化、fake），不是有状态业务领域；不直接碰 Electron/Node 原生 API
  - 新增 `apps/desktop/src/main/computer/`：平台无关执行服务与 Windows-first OS 适配
  - [`apps/agent/src/core/agent/toolCallExecutor.ts`](../../../../apps/agent/src/core/agent/toolCallExecutor.ts)、[`apps/agent/src/core/tool/contracts.ts`](../../../../apps/agent/src/core/tool/contracts.ts)：高风险工具调用的通用审批门禁、取消与超时
  - [`packages/shared/src/schema/events.ts`](../../../../packages/shared/src/schema/events.ts)、[`packages/shared/src/schema/status.ts`](../../../../packages/shared/src/schema/status.ts)：复用并补齐审批状态词汇
  - [`apps/agent/src/voice/session.ts`](../../../../apps/agent/src/voice/session.ts)、[`apps/agent/src/voice/contracts.ts`](../../../../apps/agent/src/voice/contracts.ts)、[`apps/agent/src/voice/policy.ts`](../../../../apps/agent/src/voice/policy.ts)：为 `conversation` 增加 `VoiceTarget`，复用现有语音会话
  - [`apps/desktop/src/main/capture/captureService.ts`](../../../../apps/desktop/src/main/capture/captureService.ts)：截图能力复用的既有桌面捕获实现
  - [`apps/desktop/release-profiles.json`](../../../../apps/desktop/release-profiles.json)：桌面操控首期只在含 `chat` 的 full Profile 生效
- UI/进程/协议/持久化表面：
  - Agent worker ↔ desktop main 新增反向帧；renderer 不参与、不代执行，也不直接持有桌面能力
  - 对话 UI 需要呈现工具卡、审批卡（等待确认/同意/拒绝/已取消）与语音入口状态；审批交互属于通用工具卡，不是独立 Bot 面板
  - 工具调用、审批与取消走既有会话事件/transcript 通道；本提案不新增持久化存储，不要求新数据库表
- 相关 Note：
  - [`2026-11-29-browser-agent-tools.md`](../../implemented/feature/2026-11-29-browser-agent-tools.md)：浏览器工具作为 Agent 工具、反向端口与“不做审批”的历史先例
  - [`2026-12-12-reusable-voice-conversation.md`](../architecture/2026-12-12-reusable-voice-conversation.md)：通用语音会话与 mode target 的既有提案
  - [`2026-12-17-reusable-computer-use-foundation.md`](../architecture/2026-12-17-reusable-computer-use-foundation.md)：桌面执行底座、观察/目标绑定、动作序列与未来模式复用边界

## 提案

### 1. 保持单一 Bot，对话就是超级入口

不新增“桌面操控 Bot”或“写代码 Bot”。对话入口继续只有一个 `conversation.general` Bot，工具授权通过宿主注入的能力组装 profile：

- 已有能力（工作区读写/glob/grep/edit/run-command、web、MCP）保持现状，“写代码”不另起一套工作区或 Bot。
- 宿主注入桌面能力时，为该 profile 增加桌面工具授权；未注入时不注册桌面工具，`ToolRegistry.authorize` 仍然 fail-fast。
- profile 组装继续由宿主持有，renderer 不能提供 prompt、工具实现或任意工具授权。
- 不为每个可选能力再复制整份 profile（不再写 `COMPUTER_CHAT_PROFILE` 这类组合变体）；由纯函数 `composeGeneralChatProfile({ browser, computer })` 在静态基础 profile 上追加宿主声明的可选工具组，避免 browser/computer/MCP 组合爆炸。
- **桌面操控只是工具**：不新增“进入桌面控制”的模式，不在用户进入对话/发送语音/选择入口时自动附带首张截图。模型需要看屏幕时主动调用 `computer.observe`，需要动作时主动调用 `computer.act` / `computer.app`；状态变更工具的结果本身带回完成截图与时间信息。

### 2. 桌面操控是 Agent 工具，不是 desktop 里的业务逻辑

沿用浏览器工具验证过的边界：工具定义、参数校验、模型可见语义与提示都在 Agent 进程；desktop main 只提供被窄端口约束的平台执行。模块内部命名使用 `computer`（computer-use），避免与 Electron 宿主 `apps/desktop` 及 `main/desktop` 这类路径命名混淆；用户界面仍称“桌面操控”。

首期提供三组工具（列表保持固定，参数由 schema 校验）：

- `computer.observe`：只读观察。获取当前活动窗口信息（句柄、标题、进程名、窗口区域）、枚举可用窗口、获取屏幕截图；截图有尺寸、数量、返回字节上限与缩略策略，避免撑爆上下文。
- `computer.act`：状态变更动作。移动/点击、滚动、键入文本、发送快捷键。
- `computer.app`：应用级动作。启动指定应用并返回结果；关闭/退出等破坏性动作若纳入，必须有独立参数与更强确认，首期不做。

跨进程只传递 `ComputerExecuteCommand` / `ComputerExecuteResult` 判别联合。命令按动作关闭字段集合，所有文本长度、坐标范围、超时都有 schema 上限；成功结果返回完成观察（截图、活动窗口、可选窗口列表与时间字段），业务失败统一返回 `{ ok: false, code, message }`，错误码限定为共享 schema 冻结的集合（`invalid-command`、`unavailable`、`unsupported-platform`、`action-failed`、`capture-failed`、`launch-failed`、`timeout`、`cancelled`）。与 `browser-execute` 一样，反向请求由 `agentWorkerHost` 分发、`AgentService` 注入 `executeComputerCommand`，renderer 与 preload 不新增桌面执行 IPC。

工具执行保持在 `toolCallExecutor` 的顺序模型内：同一模型响应中的状态变更动作不并发执行；每次动作前检查 `AbortSignal`，取消后不再向系统注入输入。

### 3. Windows-first 的桌面执行适配

首期只交付 Windows 适配器，其他平台在宿主层显式返回“不支持”，不静默假装成功：

- **截图**：优先复用 `captureService` 的 `desktopCapturer` 能力；坐标描述需固定 DPI 与多显示器约定，并在结果里标明目标显示器与缩放。
- **活动窗口与窗口枚举**：由 Windows 原生 API 或等价的受控实现获取前台窗口句柄、标题、进程名与边界；不能把 Answra 自己的悬浮条/面板误当作目标。
- **输入注入**：通过受控原生实现发送鼠标与键盘事件；像真实用户一样直接作用于观察到的屏幕坐标与当前系统键盘焦点，不指定目标窗口，也不按窗口身份拦截或自动激活窗口（2026-12-17 更新，历史提案曾要求显式目标窗口/聚焦校验）。
- **应用启动**：只接受可执行路径或明确的启动目标，参数受控；启动结果返回新进程/窗口信息，失败不伪造成功。
- 原生依赖的打包与 `asarUnpack` 在实施前单独验证；`answer` Profile（排除 `chat`）不启用桌面工具。

具体原生技术选型（自研 N-API 模块或成熟库）在实施 Note 中定稿并给出许可与打包证据，本提案只锁定能力边界与风险约束。

### 4. 审批：复用既有词汇，补真正的运行时链路

> 实施进度（2026-12-17）：产品决定暂不做审批运行时/UI，审批作为后续独立通用模块；当前 Windows 完整 Profile 已无审批启用桌面工具，保留硬安全边界与模型侧高风险动作确认引导。本轮工具侧只按 `ToolMetadata` 标注 `computer.observe` 为只读、`computer.act` / `computer.app` 为状态变更且 `destructive`，供后续通用审批门禁消费。

桌面状态变更动作原设计默认需要用户确认，理由是它们直接作用于用户当前桌面，与浏览器工具当初“不做审批”的取舍不同；当前产品决定接受无审批风险先运行，浏览器先例仍不作为降低桌面硬安全边界的依据。

- 只读观察（`computer.observe`）默认无需审批；写动作（`computer.act` / `computer.app`）进入审批。
- 复用共享 schema 中现有的 `tool-approval-request`、`awaiting-approval`、`denied` 语义，补齐“审批请求 → 用户同意/拒绝 → 工具继续或以拒绝结果结束”的运行时响应命令与事件；具体新增事件形状在实施前对齐 `events.ts` 单一目录。
- 审批能力做成通用工具门禁：工具在静态元数据声明是否需要用户确认，`toolCallExecutor` 执行前等待门禁；不在 `computer.*` 工具里硬编码确认弹窗，也不按工具名在 UI 里特判。
- 拒绝不终止整个 Turn：向模型返回明确的拒绝结果，模型可调整计划或向用户说明。
- 用户停止 Turn 时，等待中的审批立即取消并清理等待态；已在执行的动作收到取消信号，结果不得在取消后再回写为成功。
- UI 在通用工具卡内显示“等待确认 + 动作摘要（目标窗口/文本/快捷键）”，提供同意、拒绝、停止；审批不新开独立窗口，也不引入第二个 Bot。

### 5. 语音复用 `VoiceSession`，不复制 VAD/ASR

对话语音入口建立在既有通用语音会话之上：

- 在 `VoiceSession` 新增 `conversation` 的 `VoiceTarget`（`apps/agent/src/voice/targets/conversation.ts`，与既有 `targets/interview.ts` 平级，由 `host.ts` 装配），复用采集、VAD、ASR、打断与 TTS 管线；不在对话领域重写监听或回声门控逻辑。
- 对话面板提供语音开关/按住说话或可配置全局语音入口；语音转写作为普通用户消息进入当前对话，后续模型调用桌面工具与文字输入走完全相同的工具链路。
- 现有桌面语音采集仅支持 Windows，因此语音入口也先随 Windows 交付；不改变面试领域既有语音行为。
- 全局快捷键/唤醒词、随时打断系统播报、桌宠状态联动属于后续阶段，不阻塞桌面操控主线。

### 6. 分阶段交付

- **已落地的工具侧（本轮）**：
  - `packages/shared/src/schema/computer.ts`：冻结 `ComputerExecuteCommand` / `ComputerExecuteResult`、观察截图/时间字段、错误码与各项输入上限，并从 shared 入口导出。
  - `apps/agent/src/computer/`：`ComputerExecutionPort`、`computer-execute` 帧适配器（配对、超时、取消、关闭）、三个工具 `ComputerObserve` / `ComputerAct` / `ComputerApp`、结果格式化与内存 fake；工具在成功时把完成截图写入现有内存 `pendingImages` 队列（来源 `computer`，展示为“桌面截图”），不设 `exposeOutput`，保证 base64 不进入 transcript/事件/持久化。
  - `apps/agent/src/bots/general/profile.ts`：`composeGeneralChatProfile({ browser, computer })` 纯函数组合能力；`host.ts` 增加 `computerEnabled`（默认 `false`），只在开启时注册 `computer.*` 工具并关闭桥接。
  - `apps/agent/src/worker/protocol.ts`：新增窄帧 `computer-execute` / `computer-execute-result`。
  - `apps/desktop/src/main/agent/agentWorkerHost.ts` / `agentService.ts`：可选注入 `executeComputerCommand`，未注入时回 `unavailable`；注入时在 worker fork 参数上传 `--enable-computer`；`workerTransport.ts` / `worker.ts` 透传 `computerEnabled`。`main/index.ts` 已在含 `chat` 的 Windows Profile 注入 `ComputerService`（无审批门禁，按产品决定）。
  - 自动化测试覆盖 schema 边界、工具命令/截图入队/时间格式化/失败与取消、端口适配器配对/超时/取消/关闭、profile 组合、pendingImages 标签与 host 帧处理。
  - **已落地平台与接线（2026-12-17）**：`apps/desktop/src/main/computer/` 的 Windows 适配器、`computerService`、动作序列、Windows 平台加固（滚轮/文本节流/输入释放/进程 creation time/UWP 归因）、通用滚轮缩放（`scroll.modifiers` 支持 Ctrl+滚轮）、只读观察区域裁剪（`observe.region`）、纯屏幕坐标输入（移除目标窗口绑定/自动激活/观察 TTL，`type`/`key` 发给当前系统键盘焦点）以及 `main/index.ts` 生产注入；详见[桌面操控动作序列与观察绑定契约](../../implemented/architecture/2026-12-17-computer-use-sequence-and-observation-contract.md)、[桌面操控 Windows 平台层加固与生产接线](../../implemented/architecture/2026-12-17-computer-use-windows-hardening-and-production-wiring.md)、[桌面操控通用滚轮缩放与观察区域放大](../../implemented/architecture/2026-12-17-computer-use-scroll-modifiers-and-observation-region.md)、[桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../../implemented/simplification/2026-12-17-computer-use-generic-screen-input.md)，并补充[桌面操控目标窗口观察、自身截图排除与重复截图收敛](../../implemented/architecture/2026-12-17-computer-use-targeted-observe-and-screenshot-efficiency.md)（自身截图排除等待、同批只留最新桌面帧与直接操作已有窗口/优先 `sequence` 引导）及[桌面操控完整屏幕帧跨 Step 保留与区域截图共存](../../implemented/architecture/2026-12-17-computer-use-retained-full-screen-frame.md)（完整屏幕帧在本 Turn 每个模型请求中粘性附带，区域截图不替换整屏）。
  - **尚未落地**：通用审批运行时与 UI（当前按产品决定暂缓）、对话语音 target、实时视频输入、Windows 11 实机验收记录。
- **P0 第 0 步：Windows 原生能力与延迟 spike（先于领域接线）**：先在 desktop main 内用常驻原生层做开发期探针，验证并测量：
  - 活动窗口/窗口枚举查询（`GetForegroundWindow`、窗口边界、进程名，含 DPI 物理像素约定）；
  - 屏幕捕获并把截图缩放为长边约 1280 的 JPEG，对比 Electron `desktopCapturer`、GDI `BitBlt` 与持久 WGC/DXGI Desktop Duplication，分别记录 P50/P95；不把 PNG 或全尺寸原图放在热路径上；
  - 键鼠注入（Win32 `SendInput`）的移动/点击/键入/快捷键延迟，禁止每次动作 spawn PowerShell 或新进程；
  - 跑一个可见 demo：启动记事本 → 查询当前窗口 → 截图 → 点击 → 键入 → 再次截图，并打印每步耗时时间线；
  - 门槛：动作命令 worker 往返到注入返回 P95 ≤ 10ms，窗口查询 P95 ≤ 5ms，1080p 截图从捕获到可回传 JPEG P95 ≤ 60ms（目标 ≤ 30ms）；不达标先换捕获实现，不带慢路径进集成。探针通过后再接入 `computer.*` 工具、worker 反向帧与审批，跑真实模型闭环。
- **P0（可用的桌面观察 + 基础操控）**：共享 schema、Agent computer 工具能力模块、worker 反向端口、Windows 平台适配器（活动窗口、截图、点击、键入、快捷键、启动应用）、通用审批门禁与工具卡呈现；写动作必须有审批与取消保护；自动化测试用 fake 端口覆盖，Windows 实机手工验收。
- **P1（把体验做成超级入口）**：审批交互完善（摘要、拒绝后引导、取消清理）、窗口枚举与更多动作、截图尺寸/多显示器策略、失败恢复与提示词引导；保持单一 Bot 与单工具链。
- **P2（语音对话入口）**：接入 `conversation` VoiceTarget、对话面板语音入口、可选全局语音入口与桌宠状态联动；复用既有语音管线并补实机语音验收。

### 7. 截图时机：只由模型主动工具调用触发

速度的关键不是本地截图那几十毫秒，而是**少花模型往返**：模型一轮 `Step` 常是秒级，多问一次“让我看看”就多等一轮。截图策略同时决定视觉 token 与上传耗时，因此按以下规则做：

- **不做桌面控制模式，不自动发首图。** 桌面操控只是工具：没有“进入桌面操控”的独立模式，不在进入对话、选择入口或语音转写完成时自动附带初始截图，也不因为语音活动预热或启动屏幕捕获。截图只由模型主动调用的 `computer.*` 工具产生。
- **工具调用是唯一截图来源**：
  - `computer.observe`：模型主动观察时返回最新截图、活动窗口与时间信息，用于首次看屏、按需重看、等待目标出现或只观察指定窗口/局部等场景。
  - `computer.act` / `computer.app`：每次成功动作自带完成观察（截图、活动窗口与时间信息）作为工具结果返回，模型无需再调一次 `observe` 就能看到动作后的结果；这不是本地根据 Step 自动附图的模式，而是该工具调用自身的返回值。
- **不采用 H.264 P 帧流做截图。** P 帧依赖先前参考帧做运动补偿与残差，编码端仍需持续输入完整原始帧，客户端拿最新画面必须保留解码链并解码完整帧；模型图片接口消费的是独立完整图像，不能直接吃裸 H.264 流。为“更新截图”加编码/解码、I 帧周期、重排缓冲只会增加延迟与复杂度，丢参考帧还会花屏；当前按上下文只发极少数工具调用驱动的 JPEG，带宽不是瓶颈。只有未来接入实时视频模型且服务端协议指定视频编码（如 WebRTC 视频）时再评估视频流。
- **等屏幕稳定而非固定 sleep**：动作后以截屏哈希/低分辨率 diff 或目标窗口出现轮询到画面连续稳定，或到超时上限；应用启动等目标窗口创建后再拍，不写固定等待毫秒数。动画/视频/游戏画面永远不稳定时，到期限返回最新帧并标记 `stable: false`。
- **复用现有临时图片队列**：工具成功时把完成截图写入既有 per-session 内存 `pendingImages` 队列（与文件读取/浏览器截图共用，最多 4 张；临时图片下一次模型请求取走即清空，最新完整桌面帧在本 Turn 内保留并在随后每个模型请求中附带，区域截图只作为额外临时裁剪）；更早截图被挤出队列。截图属于模型请求的内存临时观察，**不进入 transcript、事件帧、SQLite 或磁盘**；工具不设 `exposeOutput`，工具结果与 UI 只显示窗口信息、尺寸、动作摘要与时间字段。
- **降采样与坐标约定**：默认抓活动显示器/当前窗口的 JPEG，长边约 1280、质量适度，不用 PNG 或 4K 原图；输入坐标采用相对截图/活动显示器的归一化空间（0~1000）再映射回物理像素，避免缩放、DPI 与多显示器误差；Answra 自身窗口不出现在截图里。
- **本地快路径另行评估**：类似 opensky 的固定命令解析（匹配“打开计算器”“向下滚动”等预定义句式）可本地直接执行、不进模型也不截图；它依赖固定命令表匹配而不是语义分类器，对自由表达直接放过给模型。放 P1 用真实延迟数据决定是否做；当前先保证模型主动工具调用的观察与动作完成观察闭环。

### 8. 串行语义、完成观察与时间信息

- **明确串行**：同一模型响应中的多个工具调用由 `toolCallExecutor` 按顺序逐个执行，前一个调用完全结束后下一个才开始；`computerService` 还持有进程级串行队列，跨会话也不会并发注入。模型在看到本 Step 全部结果前不会拿到中间返回。这层语义写进 `computer.*` 工具 description（遵循工具指导边界，不写进 system prompt），让模型知道“第 2 个动作一定在第 1 个完成后执行”，但也知道模型生成参数与实际执行之间、每个动作返回与下一 Step 之间都有时间流逝。
- **写动作返回完成时观察**：`computer.act` / `computer.app` 的结果不只是一个 `ok`，还返回动作完成后的最新观察（截图与窗口信息），默认无需模型再调用 `computer.observe`；`computer.observe` 自身也返回截图与捕获信息。
- **返回时间信息**：结果同时带真实时间与耗时字段，至少包括动作开始/完成时间、观察截图捕获时间、整次工具调用耗时（`elapsedMs`），以及排队、等待画面稳定、捕获等分段耗时和 `stable` 标记；当前工具侧失败结果返回结构化 `{ ok: false, code, message }` 并在模型可见文本中带实际耗时与错误码，让模型能判断是动作失败还是页面还没反应。UI 工具卡继续复用现有 `durationMs` 显示耗时，时间字段进入模型可见结果，不另造一套计时。
- **等待画面稳定必须有上限**：常规界面等待连续稳定帧或目标窗口出现后返回；动画、视频、游戏画面可能永远不稳定，到有界等待期限就取当前最新帧返回 `stable: false` 与实测耗时，绝不无限等待。模型依据返回的稳定标记和耗时决定重试或重新观察。
- **批量动作的取舍**：模型一次响应可以发多个动作，顺序确定且每次结果各带自己的耗时；但模型只能在本批全部结束后看到结果。对静态/可预测流程适合批量（如点击 → 键入 → 回车），对动态画面或实时游戏应由模型拆成“动作 → 看完成截图与耗时 → 决定下一步”，不能拿过期截图预判很久之后的坐标。工具描述要说明这一点，并提示模型把真实返回的耗时作为下一次动作的等待/重试依据。
- **实时游戏的能力边界**：时间信息能避免模型把延迟当成“没点上”而盲目重试，也能让模型做时间预判，但云端视觉模型一轮往往数秒，快速实时游戏（按帧反应的射击/动作游戏）靠截图工具调用本身无法胜任；这条链路适合常规应用、慢节奏或回合制界面。只有本地快路径或未来厂商实时视频流才可能覆盖更低延迟场景，不承诺用时间字段解决秒级延迟。

### 待确认的产品决定

1. 写动作审批默认是“每次都确认”，还是提供可记住的会话级/应用级信任？提案建议首期每次确认，先保证安全边界，再评估降噪。
2. 首期是否排除“关闭/退出应用”等退出类动作？提案建议排除，仅保留启动与输入类动作。
3. 语音入口是否接受放在 P2，以及优先面板内麦克风按钮还是全局快捷键？
4. `answer` Profile 明确不启用桌面工具；如果未来要让答题场景使用观察能力，另行评估隐私与 stealth 边界，不在本提案中放宽。

### 明确不做

- 不新增独立桌面操控 Bot、写代码 Bot 或第二套对话编排。
- 不新增“进入桌面控制”的模式入口，不在进入对话/语音转写/Step 边界自动附带首张截图，也不在语音活动时预热屏幕捕获；桌面操控只作为模型主动调用的工具存在。
- 不在 renderer/preload 执行桌面动作，不通过反向 RPC 让 desktop 代执行 Agent 工具逻辑。
- 不在 desktop 复制 Agent 工具定义、profile 授权或模型审批语义。
- 不复制 VAD/ASR/打断管线，不为对话另做语音状态机。
- 不首期支持 macOS/Linux 的原生桌面注入，不把不支持伪装为成功。

## 模块边界与目录架构

### 分层与依赖方向

```text
packages/shared/src/schema/computer.ts          跨进程 DTO / zod / 上限常量（唯一契约）
        ↑                     ↑
apps/agent/src/computer/     apps/agent/src/worker/protocol.ts（computer-execute 窄帧）
        ↑                     ↑
apps/agent/src/core/tool/     apps/desktop/src/main/agent/agentWorkerHost.ts
        ↑                     ↑
apps/agent/src/host.ts       apps/desktop/src/main/computer/（平台适配 + Windows 原生执行）
        ↓                     ↓
apps/agent/src/bots/general/profile.ts（静态 profile 组合授权；不接触平台实现）
```

- `packages/shared` 只放跨进程命令/结果 schema、错误码、上限常量；不放工具实现、窗口句柄方法、Electron 依赖或审批 UI 逻辑。
- `apps/agent/src/computer/` 只是工具能力模块，不是 `conversation`/`interview` 那种有状态领域：没有 `application.ts`、store、session/target，也不拥有 Turn/Step 或审批状态机；状态仍在既有层（Turn/Step 归 `core/session`，工具执行与审批归 `core/tool`，OS 执行队列归 desktop main `computerService`）。它只认识 `ComputerExecutionPort` 与共享 schema；不 import Electron、`apps/desktop`、`conversation` 或 UI。工具实现只依赖端口，传输适配器负责帧封装与超时。
- `apps/desktop/src/main/computer/` 只认识共享 DTO 与 OS 原语；不 import Agent 工具/profile，不解析模型语义或审批文案。`computerService` 平台无关，Windows 原生调用收敛在 `platform/windows/`，后续 macOS/Linux 只需新增 `platform/<os>/`。
- `worker/protocol.ts` 只放窄帧类型；反向桥接仍由 `agentWorkerHost` → `AgentService` 注入，不提供通用 RPC。
- 审批门禁属于通用工具层，不属于 computer 能力模块；UI 也只消费通用工具卡/审批状态。

### 目录与文件责任

```text
packages/shared/src/schema/
  computer.ts                 # ComputerExecuteCommand/Result、错误码、文本/坐标/截图上限、zod schema
```

```text
apps/agent/src/computer/
  index.ts                    # 能力模块公开入口：createComputerTools + 帧端口 bridge（host 只从此处接线）
  ports/
    computerExecutionPort.ts  # 平台无关执行端口；只暴露命令语义与结果，不暴露句柄/原生细节
  transport/
    computerPortAdapter.ts    # 端口 → computer-execute 帧；配对结果、超时、取消、close() 收口在途请求
  tools/
    index.ts                  # createComputerTools(port)，聚合三个工具条目
    runtime.ts                # 共用执行管道：校验、执行、完成截图入队、失败投影与超时
    descriptions.ts           # 串行/时间/坐标/完成观察/不可信屏幕数据等工具描述
    observe.ts                # computer.observe：活动窗口、窗口枚举、截图（只读）
    act.ts                    # computer.act：移动/点击/滚动/键入/快捷键（状态变更）
    app.ts                    # computer.app：启动应用（状态变更）
    format.ts                 # 结果/业务失败 → 模型可读文本与动作摘要的纯函数
  testing/
    fakeComputerExecutionPort.ts
```

```text
apps/desktop/src/main/computer/   # 尚未实施（后续 Windows 原生适配器）
  index.ts                    # 按 process.platform 组装 service；向 AgentService 暴露 execute/dispose
  computerService.ts          # 平台无关：参数校验、进程级串行队列、超时/取消、错误归一化、dispose
  platform/
    computerPlatformAdapter.ts  # OS 原语端口：窗口查询、屏幕捕获、输入注入、应用启动；不感知工具/审批
    unsupportedAdapter.ts       # 非 Windows 显式返回 unsupported，不伪造成功
    windows/
      windowsComputerAdapter.ts # 组合下列原语并实现 computerPlatformAdapter
      windowQuery.ts            # 前台窗口、窗口枚举、句柄/标题/进程/边界/焦点校验
      screenCapture.ts          # 适配既有 captureService/desktopCapturer；缩放、编码、多显示器/DPI 约定
      inputInjection.ts         # 鼠标/键盘/滚轮注入
      appLauncher.ts            # 受控启动与结果
      nativeBridge.ts           # 若使用原生模块，所有绑定调用集中于此
```

- `computerService` 是进程级唯一执行所有者：由 `AgentService` 创建并注入 `agentWorkerHost`，跨会话串行执行桌面动作，避免两个会话的输入交错；它不持久化状态，关闭时取消在途请求并释放资源。
- `computerPortAdapter` 只持有一段请求内的在途表与定时器；`close()` 拒绝全部在途请求，避免工具永久挂起。每次命令超时按取消处理，不自动重试有副作用的输入动作。
- `profile` 组合集中在 `apps/agent/src/bots/general/profile.ts` 的纯函数 `composeGeneralChatProfile`：宿主只在 Windows + full Profile 且执行器就绪时声明 computer 能力；未声明则不注册 `computer.*` 工具、不授予授权。`host.ts` 只接收静态 `computerEnabled` 标志，不接收 renderer 传入的授权。
- 通用审批门禁放在 `apps/agent/src/core/tool/` 下（状态机与端口），`ToolMetadata` 声明静态审批要求；`toolCallExecutor` 执行前等待门禁并响应 abort。宿主/worker/conversation 负责传递审批请求与用户决定；UI 在通用 `tool-call` 组件内呈现，不新建 computer 专属审批模块。
- `worker/protocol.ts` 追加 `computer-execute` / `computer-execute-result` 两个帧；仅 `agentWorkerHost.ts` 与 `agentService.ts` 做分发和依赖注入，不改其他 worker 帧语义。当前 `agentWorkerHost` 未收到 `executeComputerCommand` 时回 `unavailable`，不伪造成功。

### 长期演进边界

- **新增平台**：添加 `platform/<os>/` 与工厂分支即可；共享 DTO、Agent 工具、profile、worker 帧与 UI 不因平台变化而复制。
- **新增桌面能力**：在 `computer.ts` 增一个判别联合成员，在对应工具和平台适配器实现，必要处声明审批或限额；不另起工具通道或新 Bot。
- **其他宿主复用**：若 CLI/remote host 未来也需要 computer 能力，可按同一 `ComputerExecuteCommand` 与端口实现自己的执行适配；只有出现第二个真实宿主后再评估抽出独立 workspace 包，当前不提前建包。
- **未来实时视频输入**：不把 H.264 写死进当前截图链路，但也不封死。若模型厂商原生支持音视频流输入（WebRTC/实时视频协议等），在模型/provider 适配层增加 live observation 通道，接入厂商指定编码与帧率；工具语义、审批、computer 执行端口和桌面适配层不变。
- **Browser 与 Computer 分模块**：浏览器继续留在 `apps/agent/src/browser/`，管理 WebContents 标签页；computer 管 OS 级窗口/输入/截图。两者都只是工具能力模块，只共享“窄端口 + 反向帧”的模式，不合并实现。
- **语音 target**：`apps/agent/src/voice/targets/conversation.ts` 与面试 target 平级，策略复用 `voice/policy.ts`，对话 UI 只接通用语音展示原语，不重新实现音频管线。

## 影响表面

- **对话产品**：对话入口成为超级入口，但 Bot 目录、会话编排与 UI 结构不新增第二 Bot；用户通过文字或语音发起任务，在通用工具卡中看到桌面动作与审批请求。
- **工具与协议**：新增 `computer.*` 工具组与共享 DTO；`worker/protocol.ts` 增加桌面反向帧；`agentWorkerHost` / `AgentService` 增加执行注入；工具执行器增加审批等待/取消分支。
- **桌面进程**：新增 `main/computer/` Windows 原生执行适配与依赖打包；复用捕获服务；无 renderer IPC 暴露。
- **语音**：`VoiceSession` 增加对话 target 与对话面板入口；既有面试语音行为不变。
- **兼容性与发布**：桌面工具仅在 full Profile 且宿主注入执行器时可用；未注入或非 Windows 时工具不授权/显式拒绝。旧会话 transcript 与事件需要能容忍新工具与审批状态；不引入新持久化表。

## 曾考虑的替代方案

- **新增独立“桌面操控 Bot”，与通用助手并列。** 用户明确要求暂时只有一个 Bot，且桌面操作与写代码、查资料经常在同一任务中连续发生，拆 Bot 会把上下文、工具授权与交接复杂度翻倍；因此不做。
- **在 desktop 主进程直接实现桌面工具或让 renderer 发起动作。** 这与仓库既定的 Agent 工具所有权和 browser-port 边界冲突，也会让模型语义、授权和审批逻辑散落到宿主；采用反向窄端口 + 宿主注入执行器，而不是把工具搬进 desktop。
- **桌面写动作沿用浏览器工具的“无审批”先例。** 浏览器先例的用户取舍发生在受控的 WebContentsView 内；桌面输入注入可能直接修改任意前台应用，误操作代价不可比。首期保留审批，并把审批作为可独立演进的通用工具门禁，而不是照搬浏览器决策。
- **在对话领域复制一套语音监听/打断链路。** 仓库已有 `VoiceSession`、策略与桌面差异约束，第二次实现会分叉回声门控、VAD 与打断语义；采用新增 `conversation` VoiceTarget 复用同一会话层。
- **把 computer 抽成独立 workspace 包或把工具定义放进 desktop。** 当前只有 Agent 一个工具消费者，先按 shared（契约）/ agent（语义）/ desktop（平台适配）分层即可；过早建包会把 profile、工具卡与宿主装配切开，等出现第二个真实宿主或跨宿主复用需求再抽取。
- **为每个可选能力复制一份完整 Chat profile。** browser/computer/MCP 组合会随能力数指数增长，且宿主注入时容易再出现 profile 丢失；采用纯函数按静态能力标志组合基础 profile + 可选工具组。
- **用 H.264 P 帧持续流替代按需 JPEG 截图。** 最初设想是“只传差异所以快”，但编码端仍要对完整原始帧做捕获与编码，解码端必须持有参考帧链才能还原完整图像；模型图片接口只接收独立图像，本地实时流还要额外处理 I 帧、重排与延迟。当前带宽不是瓶颈，按需截图数量很少，直接用原生捕获 + JPEG 更简单且延迟更低；仅在接入实时视频模型且其协议支持视频编码时再考虑。

## 验收标准

- 可观察结果：
  - 对话入口仍只有一个 `conversation.general` Bot；完整 Profile 的 Windows 下用户可用自然语言让助手观察当前窗口/截图、点击、键入、发送快捷键与启动应用，并在写动作前看到审批请求，同意后执行、拒绝后模型收到拒绝结果并能说明。
  - 停止 Turn 时等待审批立即取消，进行中的动作不再注入输入；不支持平台返回明确失败，不显示虚假成功。
  - 输入语音时（P2）转写进入同一对话并触发同一工具链路；面试语音行为无回归。
- 自动化验证：
  - `computer` schema 校验/边界测试；Agent 工具注册、profile 组合（能力存在/缺失两种）与 `ToolRegistry.authorize` 测试；`computerService` 串行队列/超时/取消/错误归一化测试（fake 平台适配器）。
  - fake 桌面端口下的 worker 帧往返与工具调用测试：只读/写动作区分、审批同意/拒绝/取消、abort、超时与业务失败回传；串行顺序、每步时间字段、等待稳定超时返回 `stable: false`、失败也带耗时与观察的测试；通用审批门禁与取消清理测试。
  - 现有 conversation/voice 测试不回归；`pnpm verify` 与 `pnpm notes:check` 通过。
- 需要的实机验证：
  - Windows 11 上验证多显示器/DPI 下截图与坐标、前台窗口识别、鼠标点击/键入/快捷键注入、应用启动、焦点变化失败路径与 Answra 自身窗口不误判；记录 Electron 版本与操作结果。
  - 记录第 0 步延迟基线的实测 P50/P95（窗口查询、截图捕获到 JPEG、动作往返到注入），确认达到上面的门槛且常驻服务无每次调用冷启动；核对工具结果里模型实际看到的完成时间、耗时与完成截图一致。
  - 验证审批卡与停止在真实会话中的表现，以及带原生依赖的打包产物可启动并正常执行桌面工具。
  - P2 时在 Windows 实机验证对话语音采集、转写、打断与 TTS，不把面试回归当作对话验证。

## 风险

- **误操作与不可逆影响**：点击/键入可能落到错误窗口或触发破坏性操作；通过聚焦校验、只读/写动作分离、每次确认与首期不提供退出类动作降低风险，但仍接受原生命令可能失败或被目标应用拒绝。
- **提示注入**：截图与窗口文本属于不可信内容，可能诱导模型执行高风险动作；审批卡必须用结构化摘要展示真实动作参数，不能只显示模型生成的描述。
- **审批疲劳与体验割裂**：每次确认会中断连续操作，P1 可评估会话级信任降噪，但必须先有真实使用数据，不首期放宽。
- **隐私与上下文成本**：截图可能包含敏感信息且消耗大量视觉 token；需要尺寸/数量上限、必要时遮罩或仅返回活动窗口，并明确截图只作为模型工具结果而非写入新存储。
- **原生依赖与打包**：输入注入/窗口 API 的原生模块可能引入编译、许可、`asarUnpack` 与 Electron 版本兼容问题；实施前单独验证，失败时回退到更保守的能力范围而不静默降级。
- **平台与 Profile 边界**：非 Windows 与 `answer` Profile 暂不可用；若后续扩展到 macOS 需重新评估辅助功能权限与产品范围，不能直接沿用 Windows 假设。
- **语音时序**：对话语音依赖 P0/P1 工具链路与既有 Windows 采集限制；若 P2 延后，文字入口仍独立可用，不把语音就绪作为桌面操控上线前置条件。
