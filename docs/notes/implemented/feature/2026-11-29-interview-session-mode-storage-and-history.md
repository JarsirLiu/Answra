# Note：面试会话按模式独立存储与历史列表

状态：已实施

## 问题

面试演练、面试辅助和制作分身是三条独立的会话线，但原来只有三个写死的会话 ID：演练 `active-interview-conversation`、辅助 `interview-assist`、制作分身 `interview-intake`。演练和辅助只能沿同一份 transcript 继续，没有「新对话 / 清空 / 历史」，用户想重新面试只能污染旧上下文。

[面试演练/辅助支持「新对话」「清空」与历史列表](./2026-11-29-interview-session-new-and-clear.md) 先落地了新建、清空和按角色过滤的历史原型，但历史过滤依赖持久化快照里的 `activeAgentId`。这有两个问题：

1. **模式是存储分类，不是运行时回复事实**。`activeAgentId` 在 Turn 开始后才稳定；空会话、打开失败、未跑完的 Turn、未来换执行 Agent 都会让归属漂移。用它过滤历史，等于把「这条会话属于哪个模式」交给运行时状态决定。
2. **与既有红线冲突**。面试领域已经明确「不用会话 ID 前缀、不用 `activeAgentId` 猜领域」；历史过滤虽然只读，但仍在用运行时字段推断产品子模式。

用户要求：演练、辅助是不同模式的会话，必须单独存。本方案把「模式」变成面试会话的显式持久化字段，历史列表按它分区；面试仍是一个产品 `scope`，不引入物理分库。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/transcript/store.ts`：`ConversationSessionMetadata` 增加显式 `mode`。
  - `apps/agent/src/core/transcript/memoryStore.ts`：内存会话保存并返回 mode，作为 SQLite 与恢复的事实来源。
  - `apps/agent/src/core/transcript/persistence/sessionRecord.ts`、`sqlite/schema.ts`、`sqlite/sessionRows.ts`、`sqlite/sqliteConversationStore.ts`：`sessions.mode` 列、索引、读写、校验与查询过滤。
  - `apps/agent/src/core/transcript/persistence/sqlite/migration/migrations/20261129120000_interview_session_mode.ts`：新增列、索引与旧会话回填；`registry.gen.ts`、`schema.snapshot.json` 由 `pnpm db:generate` 同步。
  - `apps/agent/src/core/transcript/catalog.ts`：`ConversationSessionQuery` 增加 `mode`，移除临时的 `agentId`。
  - `apps/agent/src/interview/application.ts`：构造时注入所属 mode；`createConversation` 写入 `scope: "interview"` + `mode`。
  - `apps/agent/src/host.ts`、`worker/protocol.ts`：`interview-session-list` / `interview-session-delete` 按 mode 查询与校验；`interview-start` 带显式角色并登记语音归属。
  - `packages/shared/src/schema/session/summary.ts`：`ConversationSessionSummary` 增加可选 `mode`（字符串，不是枚举）。
  - `packages/shared/src/channels/interview.ts`、`bridge.ts`：`InterviewSessionMode` 与面试历史频道/bridge；`Start` 可带角色。
  - `apps/desktop/src/main/agent/agentService.ts`、`interview/interviewIpc.ts`、`interview/interviewCaptureService.ts`、`preload/index.ts`：角色登记、历史转发、sender/ID/role/分页校验、麦克风启动带角色。
  - `packages/ui/src/app/useInterviewSessions.ts`：按模式的活动 ID、历史分页、新建/清空/继续/删除唯一 owner。
  - `packages/ui/src/app/InterviewFeaturePanel.tsx`、`interview/chat/InterviewTextChatPanel.tsx`：把当前模式的历史与会话动作注入 `ChatPanel`。
  - `packages/ui/src/components/panels/ChatPanel.tsx`、`ChatHistoryPanel.tsx`：复用历史面板；打开历史时通知调用方刷新一次。
- UI/进程/协议/持久化表面：
  - 新增 `answra:interview:list-sessions`、`answra:interview:delete-session` 频道；会话 `Start` 增加可选角色。
  - 持久化新增 `sessions.mode` 列与 `sessions_scope_mode_updated` 索引；不新增表、不改 `session_items`、不写 `state_json`。
  - 历史查询只在 Agent 进程读 SQLite，renderer 只拿摘要；删除前由 Agent 校验归属。
- 相关 Note：
  - [面试演练/辅助支持「新对话」「清空」与历史列表](./2026-11-29-interview-session-new-and-clear.md)
  - [面试演练与辅助双模式](./2026-11-27-interview-rehearsal-and-assist-modes.md)
  - [CLI/桌面会话历史](../architecture/2026-11-14-cli-desktop-session-history.md)
  - [会话持久化契约](../../proposed/architecture/2026-11-23-session-persistence-contract.md)

## 决定

### 1. 存储分区：`scope: "interview"` + 显式 `mode`

| 维度 | 取值 |
| --- | --- |
| 产品面 | `sessions.scope = "interview"` |
| 子模式 | `sessions.mode = "rehearsal" | "assist" | "intake"` |
| 物理位置 | 仍是 `sessions.sqlite`，一条会话一行 |
| 历史查询 | `scope = 'interview' AND mode = ?` |
| 索引 | `(scope, mode, updated_at DESC, conversation_id ASC)` |

- `mode` 在会话创建时由领域显式写入，不从 ID 前缀、`activeAgentId` 或默认值推断。
- 制作分身固定使用 `mode: "intake"`，但不参与新建/清空/历史列表；它只是同一分区模型里的第三种模式。
- 已有会话如果 `mode` 不一致，`SqliteConversationStore.create` 显式拒绝，避免同一 ID 被两个模式复用。
- `mode` 为空（迁移无法判定）的旧会话在带模式显式打开时补齐归属，之后才进入该模式列表；不补写就永远不显示。

不物理分库的原因：

- 一个 worker 只有一个 store、事务与迁移链路。分库后每次 store 调用都要先知道 mode，或在外面维护 ID→mode 路由表，等于把刚去掉的推断重新引入。
- 删除、恢复、分页、清空会跨库协调；当前规模下收益低于复杂度。
- `scope + mode` 已能保证逻辑隔离；将来要按模式导出/备份，列式 `mode` 也能直接支持。

### 2. 数据模型与迁移

- `ConversationSessionMetadata` 增加 `mode?: string`；`InterviewApplication` 构造时接收 `mode`，`createConversation` 写入。
- `sessions` 增加 `mode TEXT`（可空）与索引；`SessionRowInput` / `StoredSessionRow` / `SessionListRow` 同步。会话行写入时 `mode = COALESCE(excluded.mode, sessions.mode)`，非面试会话不会把已有值写成 NULL。
- `ConversationSessionSummary` 增加可选 `mode`；`ConversationSessionQuery` 增加可选 `mode` 过滤。
- migration `20261129120000_interview_session_mode`：
  - `ALTER TABLE sessions ADD COLUMN mode TEXT;`
  - 建 `sessions_scope_mode_updated` 索引。
  - 回填 `scope = 'interview'` 的旧行：
    - 优先按 `json_extract(state_json, '$.snapshot.activeAgentId')` 映射 `interview.rehearsal → rehearsal`、`interview.coach → assist`、`interview.intake → intake`；
    - 没有跑过 Turn 的固定旧会话，按三个已知固定 ID 兜底；
    - 仍无法判定的行保持 `mode = NULL`，不进入任何模式列表。
  - `json_valid` 保护损坏的 `state_json`，避免一行坏数据阻断整库升级；字面量冻结在迁移里，不随常量改名。
- 不引入全局 `SCHEMA_VERSION`；只追加 migration 并同步 `registry.gen.ts`、`schema.snapshot.json`。迁移失败必须 fail-closed，由既有 ledger 阻止半迁移。

### 2.1 以后新增模式不再需要迁移

`mode` 是**可空 TEXT 列，不加 `CHECK` 约束**，取值在 TypeScript 侧校验（与既有 `scope` 列的做法一致：`scope` 也没有 `CHECK`，靠 `ConversationSessionScope` 收口）。

因此未来新增第四个、第五个模式（例如 `review`、`training`）只需要改代码：

- 扩展 shared 的模式类型与频道角色枚举；
- 给新领域注入自己的 `mode`、新增 Bot/profile/UI 入口；
- 建会话时由 `createConversation` 写入该值。

**不需要**新的 DDL、不需要回填、不需要新索引——新值自动落进同一条 `(scope, mode, updated_at, conversation_id)` 索引，历史查询 `WHERE scope = ? AND mode = ?` 直接可用。本次回填之所以存在，只是因为旧行早于这一列；此后的新会话在创建时就会写 mode，不会再出现「没有标签」的行。

只有以下变更才需要再加迁移，且都与「加模式」本身无关：

| 变更 | 是否需要迁移 |
| --- | --- |
| 新增一个模式取值 | 否，纯代码 |
| 给 `mode` 加 `CHECK (mode IN (...))` | 需要（SQLite 改 CHECK 必须重建表），因此明确不加 |
| 把 `mode` 改成 `NOT NULL` | 需要，且要先把 `NULL` 旧行处理完 |
| 换索引或复合键 | 需要 |
| 改成按模式物理分库 | 需要，属于架构变更，另立 Note |

这也是选择「可空列」而不是「每模式一张表 / 每个模式一个 scope」的直接理由：后两者每加一个模式都要动 schema 或产品面枚举，前者只动代码。

### 3. 会话生命周期

- **新建**：`answra:interview:new-conversation { conversationId, role }`
  - 演练、辅助都只 `createConversation(newId)` 建空会话，写入对应 `mode`，不自动开场。
  - 演练的第一条 assistant 消息由显式 begin（麦克风或「开始面试演练」）触发；辅助等用户说话。
  - 所有入口必须显式带角色；不允许 renderer 只传 ID 让主进程猜。
- **继续**：`openInterviewRehearsal(id)` / `openInterviewAssist(id)`。
  - 只恢复快照，不重新开场；打开时主进程重新登记角色。
- **开场**：`answra:interview:rehearsal-begin { conversationId }`
  - 演练的显式开始入口；空会话才开场，已有消息只确保会话存在。
  - 辅助没有 begin 语义，始终等待用户输入。
- **清空**：`answra:interview:clear-conversation { conversationId, role }`
  - 顺序：取消活动 Turn → 等待 Scheduler 收口 → `recovery.forget` → `store.clear` → `sessionRuntime.clear`。
  - 保留 ID、scope、mode、`created_at` 与 `sessions` 行；条目、inbox、`message_count`、`next_seq` 归零；不弹二次确认；不影响另一模式。
- **删除**：`answra:interview:delete-session { conversationId, role }`
  - 先读摘要，校验 `scope = "interview"` 且 `mode = role` 才删。
  - 活动回复中的会话由 store 拒绝；删除当前会话后 UI 立即新建同角色会话。
  - 物理删除，不做回收站。

### 4. 历史列表与分页

- `answra:interview:list-sessions { role, cursor?, limit? }`：
  - 默认 20 条、上限 200；复用 `(updated_at, conversation_id)` keyset 游标。
  - 只列 `message_count > 0` 的会话；新建但未发消息、清空后尚未重建的会话不出现。
  - 标题沿用首条用户消息；没有用户消息显示「未命名会话」。
- UI 打开历史时刷新一次；切换演练/辅助时预取对应 mode。
- 复用 `ChatHistoryPanel`：标题、更新时间、消息数、继续、二次确认删除、加载更多。

### 5. 语音归属

- `interview-start` 携带显式角色；worker 在启动采集前登记 `conversationId → role`。
- VAD/ASR 结算按登记角色选 Application：`rehearsal → 演练官`、`assist → 教练`、`intake → 制作分身`。
- 任意新会话 ID 或历史会话 ID 都不会再被三个固定 ID 兜底成演练。
- 角色登记只记忆显式命令，不读 mode 列反推；mode 列只负责持久化与历史分区。

### 6. 权限边界

- 不放宽通用 `ConversationChannels.ListSessions / DeleteSession`：它们仍只允许 `conversation` scope。
- 面试历史走专用频道，校验 sender、ID 形状、role 枚举、分页参数。
- renderer 不能删 coding/answer，也不能借辅助角色删演练会话；删除归属由 Agent 进程校验，不信任 renderer 的 role。

### 7. UI 状态所有权

- `useInterviewSessions` 是面试活动 ID 与按模式历史的唯一 owner：
  - 演练、辅助各自的活动 ID 与 localStorage 持久化；
  - 按 mode 刷新、翻页、继续、删除；
  - 新建同角色会话。
- 消息、`seq`、恢复仍由 Agent 的 store/session 拥有；UI 不复制事实，不从消息数量推演「是否正在回复」。

### 8. 兼容与回收

- 旧固定会话通过 migration 回填进入对应模式历史；`mode = NULL` 的旧行不显示，可在后续清理 Note 中单独处理。
- 重启后 renderer 先读 localStorage 的活动 ID，再由 open IPC 重新登记角色。
- 本次不删除旧固定 ID；它们继续作为默认会话存在，只是不再承担模式隔离职责。

### 9. 明确不做

- 不做物理分库（演练/辅助各一个数据库）。
- 不做演练/辅助混合历史列表。
- 不做历史搜索、回收站、跨设备同步。
- 不让制作分身参与新建/清空/历史。
- 不把历史模式写进 conversation/CLI 的通用会话协议。

## 影响表面

- 用户行为：演练和辅助各自拥有独立的历史列表；新建、继续、清空、删除只影响当前模式。删掉当前会话后自动得到一条同角色新会话。
- 持久化：`sessions` 新增 `mode` 列与索引；旧面试会话一次性回填。消息、`seq`、Turn 投影、`session_items` 结构不变。
- 协议：新增两个面试历史频道；`Start` 增加可选角色。通用 conversation 频道权限不变。
- 语音：新会话/历史会话的麦克风输入按显式角色结算，不再依赖固定 ID。
- 制作分身：仍为固定会话，`mode: "intake"` 只用于存储一致性，不暴露历史入口。

## 曾考虑的替代方案

- **按 `state_json.snapshot.activeAgentId` 过滤历史（初版原型）**：舍弃。模式在 Turn 开始后才稳定；空会话、未跑完 Turn、未来换 Agent 都会漂移，且与「不用 activeAgentId 推断领域」的红线冲突。
- **演练、辅助各一个数据库文件**：舍弃。需要多 store、多事务、多恢复链路，并在每次 store 调用前确定 mode；跨库分页/删除复杂度高，收益只是物理隔离。
- **把 `scope` 拆成 `interview-rehearsal` / `interview-assist` / `interview-intake`**：舍弃。`scope` 是产品面枚举，改动会扩散到 shared schema、remote、CLI、worker 路由与所有 `scope === "interview"` 分支；子模式不该升级成产品面。
- **继续用会话 ID 前缀区分模式**：舍弃。ID 前缀只是生成习惯，不是持久化事实；重启、远程客户端或恢复路径都会产生不带前缀的 ID，按前缀过滤必然漏会话。
- **放宽通用 `ListSessions / DeleteSession` 到 interview scope**：舍弃。会同时放开 renderer 删除 coding/answer 等其他域，违背既有权限红线。
- **把两个模式的会话混在一个历史列表**：舍弃。演练/辅助由不同 Bot 回复，混列后点开另一角色会话会被当成当前模式打开。
- **给 `sessions` 加 `agent_id` 列而不是 `mode`**：舍弃。`agent_id` 是执行者，不等于产品模式；未来同一模式换 Agent 会再次让历史过滤失效。`mode` 是稳定的存储分类。
- **每个模式一张表（或每个模式一个 `scope`）**：舍弃。两者都把「加一个模式」变成 schema 变更或产品面枚举扩张，每加一次都要迁移/回归全线；单列 `mode` 让新增模式退化成纯代码改动。
- **把模式塞进 `state_json`（免 DDL）**：舍弃。`state_json` 是跨域共享的 `ConversationSnapshot`，塞面试子模式会污染共享类型；列表只能 `json_extract`，用不上索引，而且每次整块覆盖快照都要保证字段不丢。
- **本期同时做历史搜索与回收站**：暂缓。先把模式隔离与基本列表做对，搜索/恢复需要新的索引与权限边界。

## 后果与防回退

- Migration 必须 fail-closed；半迁移会让会话从列表消失，依赖既有 migration ledger，不允许静默跳过。回填逻辑用 `json_valid` 包住 JSON 读取，损坏行保留 `mode = NULL` 而不是阻断升级。
- 所有面试创建入口都必须写 `mode`；漏写由 store 的 mode 校验暴露，而不是靠列表过滤兜底。
- 不要给 `mode` 补 `CHECK` 约束或改成 `NOT NULL` 来「加强约束」：那会让每次新增模式都变成一次 SQLite 重建表迁移，违背本设计的目的；约束由 TypeScript 类型与 store 校验承担。
- `mode = NULL` 的旧行不会显示，属于有意接受的代价；它们只在带模式显式打开时补齐。若用户需要批量捞回，需另立清理/修复入口。
- 更早的 JSON 会话导入（`legacySessionImport`）发生在 migration 之后，不在回填范围内；这些会话同样靠首次带模式打开补齐，导入路径不复刻作者推断。
- 删除是物理删除，只有 `ChatHistoryPanel` 的二次点击确认；没有回收站。
- 历史列表依赖 `message_count > 0`；新建未发消息、清空后的会话暂时不可见，这是既有列表语义。清空保留 `sessions` 行，不再需要「重建」。
- 打开与新建都只恢复事实；开场只能由显式 begin 触发，任何在 open/new 里调用 `startReply` 的改动都会让进入面板重新变成自动请求。
- 角色仍由 renderer 发起并显式传递；Agent 只校验会话归属，不能证明用户本意。权限边界依赖 sender 校验与 role/scope/mode 校验，不依赖 UI。
- 新增面试历史入口不得再读 `state_json` 或 `activeAgentId` 判断模式；模式只能来自 `sessions.mode`。

## 验证

- `apps/agent/test/core/transcript/interviewSessionModeMigration.test.ts`：回填优先作者 Agent、固定 ID 兜底、损坏 JSON 与非面试 scope 保持 `NULL`、索引创建。
- `apps/agent/test/core/transcript/sqliteConversationStore.test.ts`：按 `mode` 分区列表、跨模式复用 ID 被拒绝、未判定模式的旧行不进入模式列表且显式打开后补齐。
- `apps/agent/test/core/transcript/sessionItemsMigration.test.ts`：旧 schema 依次重放 session_items、删旧表和 mode migration 后与当前基线列一致。
- `apps/agent/test/worker/host.test.ts`：新辅助会话的语音按显式角色走教练 Bot，不触发演练 TTS。
- `apps/desktop/test/interviewIpc.test.ts`、`packages/ui/test/interview/useInterviewSessions.test.tsx`、`packages/ui/test/InterviewDualMode.test.tsx`：频道参数校验、按角色历史刷新/翻页/继续/删除当前会话。
- `pnpm db:generate`、`pnpm db:check`、`pnpm typecheck`、`pnpm notes:check`、`pnpm verify` 全部通过（结果见提交记录）。
- Windows 真机仍待验收：历史切回旧会话、删除当前会话后新建、清空后继续发送、旧会话语音输入、演练新会话点麦克风后才开场、辅助新会话空白。
