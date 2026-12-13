# Note：面试演练改为显式开场，清空保留会话身份

状态：已实施

## 问题

面试面板在进入、切换或恢复会话时会替用户做三件事：发起模型请求、自动开麦、给辅助会话塞一条开场白。用户的实际反馈是：

- 只想打开面试演练看一眼，界面立刻进入「思考中」，还开始录音；用户没有点麦克风，也没打算开口。
- 切到面试辅助，模型也自动发了一次请求；空会话还会凭空出现一条面试官消息。
- 「新建对话」对演练会自动重新开场，对辅助则因一条主进程白名单保持空白；同一动作在两个模式行为不一致。
- 点击「清空」直接失败：`Error invoking remote method 'answra:interview:clear-conversation': Error: 会话不存在，无法读写收件箱：active-interview-conversation`（辅助会话同样）。
- 语音合成失败时窄提示把「知道了」压成竖排，用户以为按钮坏了。

用户要求：进入面试模式不得触发 AI 思考、不得自动监听；演练与辅助必须是独立会话；清空不能报错。

## 涉及范围

- 领域会话语义：
  - `apps/agent/src/interview/application.ts`：`open()` / 新增 `beginSession()` / `getSnapshot()` / `clearConversation()`。
  - `apps/agent/src/worker/protocol.ts`、`apps/agent/src/host.ts`：新增 `interview-rehearsal-begin` 命令；新建会话对两个角色都只建空会话。
- 持久化与恢复：
  - `apps/agent/src/core/transcript/store.ts`、`memoryStore.ts`、`persistence/sqlite/sqliteConversationStore.ts`：`clear` 的语义与会话身份。
  - `apps/agent/src/core/session/sessionRuntime.ts`：`cancelSession` / `forget` 对 Scheduler 创建失败的容忍。
- 桌面主进程与协议：
  - `apps/desktop/src/main/agent/agentService.ts`：`beginInterviewRehearsal`、删除 `assistantBlankSessions`、角色不可变校验。
  - `apps/desktop/src/main/interview/interviewIpc.ts`、`packages/shared/src/channels/interview.ts`、`packages/shared/src/bridge.ts`、`apps/desktop/src/preload/index.ts`：`RehearsalBegin` 频道与 bridge。
- UI：
  - `packages/ui/src/app/InterviewFeaturePanel.tsx`：引导「开始面试演练」到 begin 的唯一接通点。
  - `packages/ui/src/app/useInterviewSessions.ts`：`beginRehearsal`。
  - `packages/ui/src/interview/voice/useInterviewMicrophone.ts`：删除 `autoStart`。
  - `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`、`chat.css`：空会话提示、通知换行。
- 相关 Note：
  - [面试演练的麦克风语音输入](../../implemented/feature/2026-11-28-interview-rehearsal-microphone-input.md)
  - [面试演练/辅助支持「新对话」「清空」与历史列表](../../implemented/feature/2026-11-29-interview-session-new-and-clear.md)
  - [面试会话按模式独立存储与历史列表](../../implemented/feature/2026-11-29-interview-session-mode-storage-and-history.md)
  - [面试演练只在引导完成后自动开场](../../implemented/bug-fix/2026-11-29-interview-opening-gated-by-onboarding.md)
  - [桌面本地 Agent worker 崩溃循环与 idle 状态控件连带禁用](./2026-12-04-desktop-agent-worker-crash-and-idle-controls.md)
   - [演练进入改为显式开始按钮](../feature/2026-12-13-interview-rehearsal-explicit-start-button.md)：本 Note 里「点麦克风开始」已被按钮取代，以新 Note 为准。

## 根因

### R1：「打开会话」同时是读取和启动模型

`InterviewApplication.open()` 对空演练会话无条件 `startReply(..., "opening")`，对辅助则依赖主进程的 `assistantBlankSessions` 白名单跳过开场。打开本应是恢复事实，却被当成「进入即开始面试」的触发器：

- UI 挂载面板就调用 `open`，用户没有表达开始意图也会请求模型。
- 「新建对话」复用 `open`，于是新建即开场。
- 辅助的空白依赖一份进程内白名单，重启后语义消失，且与演练分叉。

### R2：演练进入即开麦

`useInterviewMicrophone` 为演练增加了 `autoStart`，面板挂载后立即申请麦克风并开始采集。打开页面、切换模式、恢复历史会话都会触发，和「开始演练」不是一个显式动作。

### R3：清空删掉了刚被恢复链依赖的会话行

`SqliteConversationStore.clear()` 把 `sessions` 行物理删除；但 `SessionRuntime` 的 Scheduler 和 inbox 仍以「会话行存在」为前提。清空后任何写入口（发送、打开、恢复协调器）都会走 `ensureRecovered → resumeQueued → scheduler → inbox.create → requireSession`，查不到行就抛「会话不存在，无法读写收件箱」。

之前的补丁是在发送前 `store.create()` 把行补回来，但这让「清空」变成「删除再重建」：每次都要重新决定 scope/mode/created_at，任何一步失败都会让会话回到不一致状态。

### R4：清空顺序没有先让运行时放弃会话

`clearConversation` 只调 `recovery.forget`，没有先取消活动 Turn 并等待 Scheduler 收口；清空与恢复可能并发，旧 Scheduler 仍会尝试写已清空的条目。

### R5：窄提示没有给按钮保留宽度

`.interview-tts-notice` 用 `space-between` 排列文本与「知道了」，窄面板下长错误文本抢走全部宽度，按钮被压成逐字换行。

## 决定

1. **打开是只读恢复，开场是显式命令**：`open()` 对演练/辅助只创建并恢复会话，永远不发起模型请求；资料整理保留引导开场，交接任务仍可触发一次开场。新增 `beginSession()` 作为唯一显式开场入口；麦克风启动与「开始面试演练」都走它。
2. **新增显式 worker 命令**：`interview-rehearsal-begin` 由桌面 `beginInterviewRehearsal` 转发；不把「开始」伪装成 open，也不让 renderer 用 open 的副作用表达意图。
3. **两个模式的新会话都是空的**：删除 `assistantBlankSessions`；演练不再因 `open` 自动开场，辅助也不再需要白名单。演练由对话区「开始面试演练」按钮在用户确认后产生第一条 assistant 消息。
4. **进入不自动开麦**：删除 `autoStart` 参数与 effect；演练空会话显示「开始面试演练」按钮，确认后由同一手势开麦并提交开场（见 2026-12-13 Note）。
5. **清空保留会话身份**：`clear` 保留 `sessions` 行的 `conversation_id` / `scope` / `mode` / `workspace_root` / `created_at`，只清 `session_items`、inbox、游标与计数；列表仍按 `message_count > 0` 过滤，所以清空后从历史消失但可直接续写。删除仍是物理删除。
6. **清空先收口再清数据**：`clearConversation` 顺序为取消活动 Turn → 等待 Scheduler 收口 → 清除交接/恢复标记 → `store.clear` → `sessionRuntime.clear`。
7. **角色不可变**：`rememberInterviewRole` 对同一会话 ID 的冲突角色直接抛错，阻止演练/辅助共用同一会话。
8. **提示换行**：`.interview-tts-notice` 的文本允许 `overflow-wrap: anywhere`，按钮 `flex: none; white-space: nowrap`。

## 修复

| 位置 | 实际修改 |
| --- | --- |
| `interview/application.ts` | `open()` 对演练/辅助只恢复；抽出 `maybeOpen`；新增 `beginSession`；`getSnapshot` 纯读；`clearConversation` 不再走恢复链 |
| `worker/protocol.ts` / `host.ts` | 新增 `interview-rehearsal-begin`；`interview-new-conversation` 对两个角色都只建空会话 |
| `core/session/sessionRuntime.ts` | `cancelSession` 容忍 Scheduler 创建失败并等待 idle；`forget`/`dispose`/`shutdown` 不再制造未处理拒绝 |
| `core/transcript/store.ts` + 两个实现 | 新增 `exists()`；SQLite `clear` 保留 `sessions` 行并重置条目状态；删除 `create()` 补行补丁 |
| `desktop/main/agent/agentService.ts` | 新增 `beginInterviewRehearsal`；删除 `assistantBlankSessions` 与自动刷新快照；角色冲突直接抛错 |
| `interviewIpc.ts` / `channels/interview.ts` / `bridge.ts` / `preload` | 新增 `RehearsalBegin` 频道、handler、bridge 与 dispose |
| `ui/useInterviewSessions.ts` / `InterviewFeaturePanel.tsx` | 进入只写阶段并建空会话；begin 移到对话区按钮，面板等空会话建好再挂载 |
| `ui/useInterviewMicrophone.ts` | 删除 `autoStart` 与自动开麦 effect |
| `ui/InterviewTextChatPanel.tsx` / `chat.css` | 空会话提示；TTS 失败提示换行与按钮不压缩 |
| `interview/coach/*` | 删除辅助的 `openingPrompt` 与 `INTERVIEW_COACH_OPENING_PROMPT` |

## 曾考虑的替代方案

- **保留 open 自动开场，在 renderer 记录「是否已经打开过」：** 舍弃。打开状态不是持久事实；重启、多个客户端、历史切回都会让判断失真，而且仍把模型启动藏在读路径里。
- **给 open 增加 `autoStart: boolean` 参数：** 舍弃。等于把「是否启动模型」变成调用方布尔开关，任何漏传都回到原问题；显式命令比参数默认可审计。
- **继续用 `assistantBlankSessions` 区分辅助：** 舍弃。进程内白名单不持久，重启后辅助会重新出现开场白；两个角色应共用同一「新会话为空」规则。
- **清空时删除会话行，发送前再 `create()` 补回：** 舍弃。这是对根因的补丁：身份字段需要重新推断，且与并发恢复竞争；保留行只清内容更简单。
- **清空等于删除再加新 ID：** 舍弃。用户要的是「清空当前会话」，不是换一条；历史与角色登记都不应因清空改变。
- **演练自动开麦但提供关闭开关：** 舍弃。默认动作就应当是用户点麦克风；设置项只会把惊吓变成配置负担。
- **在 UI 造一条静态开场白冒充模型消息：** 舍弃。UI 会显示一条从未发生的模型输出，清空/历史/朗读语义都会错位。

## 后果与防回退

- 进入面试演练、切模式、恢复历史会话都不再产生模型请求；`beginSession` 是唯一新增开场路径，`open` 里出现 `startReply` 即回退。
- 新建对话在两个模式都必须为空；`interview-new-conversation` 不能再调用带开场的 open。
- 清空后不得再需要 `create()` 补行：`conversationStoreContract.test.ts` 断言 memory/sqlite 清空后 `exists === true` 且可直接续写；任何把 clear 改回物理删除的改动都会失败。
- `clear` 必须保留 `mode` 与 `created_at`，否则历史分区和排序会漂移；SQLite 测试直接查行验证。
- 角色登记不可变：同一个 ID 先登记 rehearsal 再登记 assist 必须抛错，防止两个 Application 写同一条 transcript。
- 麦克风不自动启动：`useInterviewMicrophone` 不再接收 `autoStart`；演练空会话由「开始面试演练」按钮在点击手势内开麦，提示只在没有消息、没有开场、没有监听时出现。
- 清空的错误文案不再可能出现「无法读写收件箱」；恢复入口只允许在会话行存在时运行。

## 验证

- `apps/agent/test/interview/application.test.ts`：`open` 不开场且为空；`beginSession` 才产生 opening；辅助 open/begin 均无 Turn；新建/清空后可再次 begin；交接只消费一次；无端点/未就绪时不开场。
- `apps/agent/test/core/transcript/sqliteConversationStore.test.ts`：清空后行仍在、`message_count`/`next_seq` 归零、`created_at` 不变、可直接续写；不再需要 create 补行。
- `apps/agent/test/core/transcript/conversationStoreContract.test.ts`：memory 与 sqlite 共用「清空保留身份并复用」契约。
- `apps/desktop/test/agentService.test.ts`：open 只发 open 命令，`beginInterviewRehearsal` 才发 `interview-rehearsal-begin`。
- `apps/desktop/test/interviewIpc.test.ts`：begin handler 转发正确会话 ID。
- `packages/ui/test/interview/useInterviewMicrophone.test.tsx`：即使传演练角色也不会自动开麦。
- `packages/ui/test/interview/RehearsalMicrophone.test.tsx`：空会话显示提示、不请求模型；已开始会话才有朗读菜单；辅助无朗读。
- `packages/ui/test/InterviewDualMode.test.tsx`：进入演练不调用 begin；两个角色 transcript 隔离。
- `packages/ui/test/interview/InterviewOnboardingPanel.test.tsx`：从资料页进入演练不调用 begin，点对话区按钮才调用 begin 并显示开场。
- `pnpm verify` 全量通过（lint / typecheck / db:check / vitest / profiles / architecture / tokens / notes）。
- 真实 Windows 11 交互（进入演练不思考/不监听、开始演练开场、清空不再报错、辅助空白、提示不竖排）仍需用户实机验收。
