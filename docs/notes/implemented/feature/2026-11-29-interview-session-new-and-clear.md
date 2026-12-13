# Note：面试演练/辅助支持「新对话」「清空」与历史列表

状态：已实施

## 问题

面试面板原来只有三个写死的会话 ID（演练 `active-interview-conversation`、辅助 `interview-assist`、制作分身 `interview-intake`）。演练和辅助只能用同一份历史继续聊，没有「新对话」「清空」也没有历史入口；用户想重新面试一次只能沿用旧 transcript，前面的回答会一直污染上下文。普通对话面板早已有「历史 / 新对话 / 清空」，面试面板没有，体感割裂。

## 影响表面

- 演练、辅助两个子模式各自新增 header 动作「历史」「新对话」和「清空」；制作分身对话不受影响，也没有这些入口。
- 「新对话」生成新的会话 ID：演练与辅助的新会话都是空白；演练进入后显示「开始面试演练」按钮，由用户在对话区确认后才开麦并开场（2026-12-13 修订，见 [演练进入改为显式开始按钮](./2026-12-13-interview-rehearsal-explicit-start-button.md)）。旧会话留在 `scope: "interview"` 的 SQLite 里，并可从历史列表切回。
- 「历史」按当前子模式列出该角色过去的会话（标题、更新时间、消息数），支持继续与删除；删除当前会话后自动新建一条同角色会话。两个模式各自分页，不混列。
- 「清空」直接清掉当前会话消息并把 `seq` 归零，不弹二次确认（沿用既有面试清空约束）；保留会话 ID、scope 与 mode，演示与辅助各自独立。
- 活动回复进行中禁用历史/新建/删除，避免在运行中换会话/清零导致 Turn 与游标错乱；取消仍走既有 `cancelTurn`，不新增取消路径。

## 涉及范围

- `packages/shared/src/channels/interview.ts`：新增 `NewConversation` / `ClearConversation` / `ListSessions` / `DeleteSession` 频道与显式角色；既有 open/snapshot/assist-message 频道改为可带可选 `conversationId`，`Start` 可带角色。
- `packages/shared/src/bridge.ts`：暴露新建/清空、历史列表/删除方法，既有面试方法接受可选会话 ID。
- `apps/desktop/src/main/agent/agentService.ts`：用显式角色表记录面试会话归属，替代按 ID 猜领域的快照恢复；新增新建/清空转发。
- `apps/desktop/src/main/interview/interviewIpc.ts`、`apps/desktop/src/preload/index.ts`：新 handler 的 sender/ID 校验与转发。
- `apps/agent/src/worker/protocol.ts`、`apps/agent/src/host.ts`：新增显式领域命令，按命令类型与角色路由，不按 ID 前缀推断；`cancel-turn` 也接受可选角色。宿主维护面试会话角色登记表，VAD/ASR 结算按它选 Application；新增 `interview-session-list` / `interview-session-delete`，列表按持久化 `mode` 过滤，删除前校验 scope 与 mode。
- `apps/agent/src/core/transcript/catalog.ts`、`persistence/sqlite/sessionRows.ts`、`sqliteConversationStore.ts`：会话查询新增 `mode` 过滤，读 `sessions.mode` 列（列与 migration 见[面试会话按模式独立存储](./2026-11-29-interview-session-mode-storage-and-history.md)）。
- `packages/shared/src/channels/conversation.ts`、`apps/desktop/src/main/conversation/conversationIpc.ts`：通用取消频道转发面试角色。
- `apps/agent/src/interview/application.ts`：新增 `clearConversation`，顺序为取消活动 Turn → `recovery.forget` → `store.clear` → `sessionRuntime.clear`。
- `packages/ui/src/app/useInterviewSessions.ts`（新增）：演练/辅助各自的活动会话 ID、localStorage 持久化与按角色的历史分页，唯一 owner。
- `packages/ui/src/interview/chat/useInterviewTextChat.ts`、`InterviewTextChatPanel.tsx`、`apps/desktop/src/renderer` 装配：活动 ID 由会话 owner 注入；把 `ChatPanel` 已有的 header 动作与历史面板接上。
- `packages/ui/src/components/panels/ChatPanel.tsx`：新增 `onHistoryOpen`，打开历史时让调用方刷新一次，不复制列表状态。

## 决定

1. **领域归属必须显式传**：新会话 ID 不携带可推断领域的语义；新建/清空/发送命令都带 `role: "rehearsal" | "assist"`，worker 按命令类型与角色选 Application，不使用前缀或 `activeAgentId` 猜测。这与[面试演练与辅助模式](./2026-11-27-interview-rehearsal-and-assist-modes.md)和[CLI/桌面会话历史](../architecture/2026-11-14-cli-desktop-session-history.md)的红线一致。
2. **不复用 conversation 频道的创建/清空**：`create-conversation` 写 `scope: "conversation"`，`clear-conversation` 会把 interview 误路由到 `ConversationApplication.clearConversation`，不会清掉面试自己的 `SessionRuntime`/恢复标记。面试必须走自己的命令。
3. **活动 ID 存 renderer，事实存 SQLite**：`useInterviewSessions` 只保存「当前用哪条会话」和本地存储；消息与 `seq` 仍由 `core/session` 与 `SqliteSessionItemStore` 拥有。重启后先打开该 ID，再由 IPC 注册角色。
4. **清空语义**：保留会话 ID、scope 与 mode，只清条目、inbox、游标与计数（SQLite 保留 `sessions` 行，`message_count`/`next_seq` 归零，不再删除后重建）；不弹确认、不影响制作分身。取消仍走 `cancelTurn`，禁用入口期间不需要新取消机制。
5. **新对话语义**：两个角色都只 `createConversation(newId)` 建空会话，不自动开场；演练开场由显式 begin（麦克风或「开始面试演练」）触发，辅助等用户说话。切模式不重置另一模式的活动 ID。
6. **停止回复也显式传角色**：`cancelTurn` 可选带 `role`，Agent 侧按角色选演练/辅助 Application；不再靠 `activeAgentId` 猜，避免新辅助会话被演练运行时取消。
7. **历史列表按角色分页**：`ListSessions` 必须带 `role`，Agent 侧用持久化的 `sessions.mode` 过滤 `scope: "interview"`，UI 只拿一个模式的结果；不复用只允许 `conversation` scope 的通用历史频道，也不给 renderer 放开删除任意 interview 会话的权限。
8. **删除前在 Agent 侧校验归属**：`DeleteSession` 先读摘要，`scope` 与 `mode` 都和 `role` 匹配才删；删掉当前会话时 UI 立即新建同角色会话，不把界面留在已删除 ID 上。
9. **模式作为持久化字段**：本 Note 初版把作者 Agent 塞在 `state_json` 里用 `json_extract` 过滤；该做法随后被[面试会话按模式独立存储](./2026-11-29-interview-session-mode-storage-and-history.md)取代，改为显式 `sessions.mode` 列 + 一次性回填。此处只保留结论：历史按模式分区，不靠运行时字段推断。
10. **语音结算同样按登记角色路由**：`interview-start` 也带角色，worker 在启动前登记；VAD/ASR 结算不再只认三个固定 ID，新建/恢复的会话都能落回正确 Application。

## 曾考虑的替代方案

- **新对话 = 清空当前 ID 再 open**：舍弃。会丢掉旧会话，做不到「旧会话留在库里」；用户明确选了生成新会话。
- **让 renderer 生成带 `interview-rehearsal` / `interview-assist` 前缀的 ID 并按前缀路由**：舍弃。违反「不用会话 ID 推断领域」的既有红线；后台服务、远程客户端也会产生同类 ID。
- **复用 `ConversationChannels.ClearMessages` 和通用 `create-conversation`**：舍弃。前者只把演练 ID 列入白名单且会走错 Application；后者写死 conversation scope。
- **复用通用 `ListSessions` / `DeleteSession` 频道并放宽到 interview scope**：舍弃。那会同时放开 renderer 删除 coding/answer 等其他域，违背既有权限红线；历史必须由面试专用频道按角色收窄。
- **把两个子模式的会话混在一个历史列表里**：舍弃。演练与辅助由不同 Bot 回复，混列后点开另一角色的会话会被当成当前模式打开；必须按角色过滤。
- **在 renderer 用会话 ID 前缀区分角色**：舍弃。新 ID 前缀只是生成习惯，不是事实；worker 重启、远程客户端或手工恢复都会产生不带前缀的 ID，按前缀过滤必然漏会话。
- **给 `sessions` 表加 `agent_id` 列并迁移回填**：舍弃。作者已在 `state_json` 里，`json_extract` 足够小范围过滤；后来改用 `mode` 列时也确认 `agent_id` 不是产品模式，见[面试会话按模式独立存储](./2026-11-29-interview-session-mode-storage-and-history.md)。
- **清空也弹确认框**：舍弃。既有面试 Note 明确「清空不得接入浮窗确认」。

## 后果与防回退

- 新增面试会话 ID 必须先经过 `open/new` 命令在主进程登记角色，否则 `Start`、消息和快照会被 IPC 拒绝；这是防止 renderer 伪造任意会话的边界。
- `snapshotCommandFor` 对未登记的面试 ID 会回落到 conversation 快照；后续新增面试会话入口必须同时登记角色，否则 worker 重启后恢复错领域。
- 历史列表只展示 `message_count > 0` 的会话；刚新建但还没消息的会话不会出现，清空后也会暂时从列表消失，直到产生新消息。这是既有列表语义，不在面试域另写过滤。
- 清空不等删除：会话身份必须保留，下一次发送直接复用同一行；任何「清空时删行、发送前补 create」的改法都会重新引入身份字段推断与并发恢复竞争，见[面试演练改为显式开场，清空保留会话身份](../bug-fix/2026-12-04-interview-explicit-rehearsal-begin-and-clear-identity.md)。
- 新建会话不得自动开场：打开与新建都只恢复/创建空会话，开场只能由显式 begin 触发。
- 历史过滤依赖持久化的 `sessions.mode`；任何绕过 `InterviewApplication.createConversation` 直接造会话行的路径都可能让会话在列表里“消失”。新增面试会话入口必须走 `InterviewApplication`，不能直接写 SQLite。
- 删除是物理删除，不做回收站；`ChatHistoryPanel` 的二次点击确认是唯一保护。
- 重启后历史列表需要 worker 启动并读取 SQLite；worker 未就绪时列表可能短暂为空，重试由打开历史触发。
- 切模式时仍各自持有活动 ID；`rehearsalStartedAt` 与 `profile.xml` 的写入权不变，新对话不得改引导阶段或画像。
- 清空入口禁用条件依赖 `activeTurnId`/`opening`，不能靠 UI 自己推演「正在回复」。

## 验证

- `packages/ui` 测试覆盖：新对话生成新 ID 并重新打开演练/辅助；清空调用面试专用方法且不清另一模式；历史按角色刷新、翻页合并、继续与删除当前会话；历史面板打开时刷新并可切回旧会话。
- `apps/desktop` 测试覆盖：新 handler 的 sender 校验、非法 ID/角色拒绝、开始采集与会话命令转发显式角色。
- `apps/agent` 测试覆盖：`clearConversation` 取消活动 Turn、seq 归零、空快照；新会话按 role 落对应 Application；SQLite 历史按 `mode` 过滤、跨模式复用 ID 被拒绝、未判定模式的旧行不进入模式列表；新辅助会话的语音仍走教练 Bot（不触发演练 TTS）。
- `pnpm notes:check` 与 `pnpm verify` 结果见提交记录；Windows 实机上的新会话开场、历史切换、删除当前会话后新建、清空后继续发送仍待验收。
