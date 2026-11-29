# Note：按 Bot 隔离的长期记忆与异步整理

状态：提案

## 问题

Coding 领域计划在同一会话中由多个职责不同的 Bot 通过 `TurnHandoff` 接力。当前 Session transcript、checkpoint 和压缩摘要属于会话：checkpoint 只帮助当前会话续跑，不是 Bot 的跨会话长期记忆。现有 handoff 投影也不会把来源 Bot 的私有工具调用、reasoning 或长期记忆交给目标 Bot。

用户希望各任务 Bot 能积累自己的长期经验，同时由专门的记忆管理者集中筛选、更新和去重；任务 Bot 在与用户协作时可随时提出值得记住的内容，也可由后台 Agent 异步处理，不能让记忆更新阻塞主任务或直接把未验证模型猜测写成长期事实。

需要明确三个尚未建立的能力：

1. 按稳定 Bot 身份和工作区隔离的长期记忆存储及读取授权；
2. 记忆候选的来源、状态、纠错、删除和用户可见性；
3. 可持久化、可取消、可重试且不与普通 Turn 争夺会话状态的后台记忆整理任务。

## 涉及范围

- 代码/模块（实施时）：`apps/agent/src/coding/`、`apps/agent/src/core/session/`、`apps/agent/src/core/transcript/`，以及经第二个真实领域消费者验证后再判断是否提升为共享 `core/memory/`。
- 存储：Coding SQLite 会话库当前只承载 `sessions` 与 append-only `session_items`；Bot 长期记忆不能伪装成 transcript 或 `ContextCheckpoint`，需单独定义实体、索引、事务和保留策略。
- CLI：首个产品入口是 Coding TUI 的查看、批准、编辑、删除和暂停记忆能力；宿主 I/O 注入规则不变。
- 相关 Note：
  - [Bot 目录与会话参与者选择](./2026-11-12-bot-catalog-and-conversation-selection.md)
  - [AI 主动选择 Bot 接管会话](../feature/2026-11-14-ai-driven-bot-handoff.md)
  - [会话上下文摘要压缩与旧上下文归档](./2026-11-13-conversation-context-compaction-and-archive.md)
  - [Session/Turn/Step 边界与异步 worker 方向](./2026-11-21-session-turn-step-boundaries.md)
  - [SQLite 会话 transcript 存储](../../implemented/architecture/2026-11-17-sqlite-transcript-store.md)
  - [会话持久化条目契约](./2026-11-23-session-persistence-contract.md)
  - [项目控制的逐次模型请求循环](./2026-11-24-project-controlled-model-request-loop.md)
  - 本机参考：`D:\apps\codex\codex-rs\memories\write\src\start.rs`、`phase1.rs`、`phase2.rs`、`runtime.rs`；`D:\apps\claude-code\src\memdir\memdir.ts`、`src\services\extractMemories\extractMemories.ts`、`src\services\autoDream\consolidationPrompt.ts`、`packages/builtin-tools/src/tools/AgentTool/agentMemory.ts`。这些是本地 checkout 的参考，不是 Answra 依赖。

## 影响表面

- 任务 Bot 仍是用户可见的执行者，继续使用各自 system prompt、工具白名单和现有 `TurnHandoff`；handoff 传递任务与获授权的会话上下文，不隐式复制其它 Bot 的长期记忆。
- 当前 Bot 可提交“记忆候选”；候选带来源和范围，默认进入待整理队列，不立即成为可信记忆。
- 专用 MemoryManager 是内部后台 Agent/worker，不是团队目录成员，不接收用户普通消息，不参与 `TurnHandoff`，不出现在用户选择的 Bot 列表中。
- 长期记忆默认按 `(workspace identity, botId)` 隔离；另设明确的用户级范围供跨项目偏好使用。团队共享记忆不在首期范围。
- 首期只实现 CLI Coding；不声称 Conversation、Interview 或桌面端已经接入。

## 提案

### 1. 区分四种不同的数据

| 数据 | 所有者 | 生命周期 | 是否直接作为长期记忆 |
| --- | --- | --- | --- |
| Session transcript | Session | 会话保留策略 | 否；是事实来源之一 |
| Context checkpoint | Session | 压缩/恢复 | 否；只服务当前会话上下文 |
| MemoryCandidate | Bot + 来源会话 | 待处理、拒绝或升级 | 否；未批准前只是候选 |
| ActiveMemory | 指定 Bot 和 scope | 跨会话，直到替代/删除/过期 | 是；必须可追溯和撤回 |

不能把 checkpoint 自动复制成长期记忆，也不能把长期记忆混入 `session_items`。历史 transcript 是证据，不是每次整理都可无限扫描的隐式数据库。

### 2. 记忆范围、身份与访问控制

首期支持两种私有 scope：

- **workspace + bot**：例如 `coding.engineer` 在一个已识别项目中的长期决策、用户确认的项目约束、常用验证流程。
- **user + bot**：明确可跨项目适用的协作偏好。只有用户明确认可或确认通用性时才进入此范围。

每个 Bot 只读取自己的记忆；MemoryManager 可在受控任务中读取指定 scope 并维护该 scope。默认不做 Bot 间共享、全局搜索或自动从一个项目复制到另一个项目。跨 Bot 共享要成为显式、带来源和可撤销的授权操作，而不是团队成员身份的副作用。

工作区身份不得仅用显示路径字符串猜测。Coding 宿主当前已注入 `workspaceRoot`，但长期记忆要先定义规范化项目身份：优先从真实 `.git` 根识别仓库，非 Git 目录按明确策略退化为规范化根路径；worktree 是否共享记忆须由提案验收锁定。路径变更不能导致静默读取其他项目记忆。

记忆内容是不可信资料，不是 system policy：作为有界 user-context 注入或通过受控读取工具按需加载；不得覆盖 AGENTS.md、用户当轮指令、工具白名单或权限。涉及文件/符号/命令的记忆在建议或执行前必须重新核实当前仓库事实。

### 3. 候选写入与 MemoryManager

任务 Bot 在明确指令（“记住/忘记”）或高置信度、跨会话有用的事实时，只调用窄能力 `submitMemoryCandidate`，提交结构化候选：

```ts
interface MemoryCandidate {
  candidateId: string;
  ownerBotId: string;
  scope: MemoryScope;
  content: string;
  reason: string;
  source: { sessionId: string; turnId: string; messageIds: readonly string[] };
  requestedAction: "upsert" | "forget";
}
```

`ownerBotId` 和允许的 scope 由宿主从当前 `StepStart.agentId`、Bot 定义和工作区上下文绑定；模型不得任意指定别的 Bot 或根路径。边界校验消息引用属于来源会话、scope 在授权范围、大小限制和敏感信息策略。用户明确要求忘记时进入可优先处理的删除候选，并尽快阻止后续注入；删除需清除索引和派生摘要，且明确是否保留仅供审计的删除 tombstone。

MemoryManager 的职责是：批量读取候选和目标 Bot 当前记忆；合并重复内容、处理冲突、验证来源足够、拒绝短期任务状态/可从代码重新推导的内容/凭据与敏感信息；生成结构化变更计划；在 scope 锁和版本检查下提交事务；记录变更前后版本与来源。它不得执行项目工具，不得修改工作区代码，不得访问未授权 Bot 的记忆，也不得递归派生 worker。

首次落地时，所有模型生成的变更计划都需用户确认后提交；用户明确说“记住 X”可直接建立候选，但仍经 MemoryManager 校验。稳定后是否允许低风险候选自动提交，以实测误记/删除率另立决定。不可把“让模型直接编辑 MEMORY.md”作为首版写入协议。

### 4. 后台任务边界

后台整理不能同步等待在当前 provider Step 中，也不能直接调用 `TurnExecutor` 私有状态或复用用户可见 Coding session。目标端口是 durable `MemoryJob` 队列，由 Agent host 在 turn 结束/会话空闲等明确边界调度；入队立即返回，普通任务 Bot 可继续响应。

每个 job 至少记录：scope、ownerBotId、候选 ID 集合、状态、创建/领取时间、尝试次数、幂等键、输入版本和结果版本。worker 需要单一领取者/租约、scope 级互斥、有限并发、取消/关闭收口、指数退避或有界重试、崩溃后可恢复；重复执行不得重复应用同一变更。活跃 Coding turn 时可先只入队，在 turn 结束后启动；MemoryManager 必须有独立受限上下文，不可写入用户 transcript 或推进用户 Turn 的 `activeAgentId`。

现有 session Note 中 `SessionSupervisor`、`SessionRegistry`、父子 Session、inbox 和 durable admission 是未来方向，不是当前可直接调用的实现。首版不应先建设通用多 Agent 委派系统来做记忆；应由 Coding host 所属后台队列提供最窄可验证的 memory job port。若队列需要跨进程重启可靠运行，必须先有它自己的持久化契约/SQLite 表和生命周期，不得 fire-and-forget `void promise` 伪装成 durable。

### 5. 读取与召回

首期采用小型、确定且可检查的读取面：

1. 每个 `(workspace, bot)` 有一个严格限行/字节数的入口索引，列出 topic 记忆的一行描述；Bot 启动/准备时仅注入该 Bot 索引的有界内容。
2. 详细记忆通过 `memory.search/read` 窄工具按 scope 查询，工具自动绑定当前 Bot 和 workspace，不接受任意路径。先以 SQLite 元数据 + 确定性全文/词项检索或索引候选，不先引入向量数据库或额外 selector 模型调用。
3. 搜索结果有总条数、字符/token 上限、来源和更新时间；项目代码事实以实际仓库读取为准，过期记忆不得作为事实断言。
4. 每轮已注入/已展示记忆做去重，避免重复占用上下文；用户明确要求忽略或忘记时，当轮禁用相关内容。

Codex 值得借鉴的是读取/写入路径分离、候选提取与 consolidation 两阶段、后台子 Agent 的权限收窄、scope 锁、并发/租约与失败重试；其记忆是用户级而非 per-Bot，不能直接照搬身份模型。Claude Code 值得借鉴的是自定义 Agent 独立 memory 目录、project/user/local scope、短索引 + topic 文件、显式记忆类型、异步 extract 与 Dream consolidation、路径/符号链接防护和用户可见管理；不照搬模型直接写文件、开放工具集或团队远程同步。

### 6. 持久化落位

长期记忆不是 transcript、checkpoint 或现有 `sessions.sqlite` 的两张业务表之一。首期设计独立 memory store contract；确定使用 SQLite 时，在专属 memory 数据库或明确定义的同库新增表中保存候选、记忆版本、来源、job 与锁/租约。选择前评估删除级联、备份、事务、并发多 Agent host 和 schema 迁移，不得直接写共享配置文件或散落 Markdown 后再靠扫描推断状态。

记忆正文是否采用 SQLite 文本字段，还是 SQLite 元数据 + 受限 Markdown/JSON 文件，需要通过并发原子更新、用户编辑、查询与备份需求比较后决定。首版避免双真相源：正文只能有一个权威存储；入口索引应由记忆记录生成，或作为同事务维护的投影，不能由两个写者分别维护。

### 7. 分阶段实施与前置

**P0：领域与异步兼容契约（评审后，先定边界不建通用 worker）**

- 定义 Bot/workspace scope、稳定项目身份、MemoryCandidate/ActiveMemory 的来源与版本、敏感信息和“记住/忘记”语义。
- 明确 MemoryJob 若引入，属于独立于 Session Turn 的后台维护工作；job 状态不塞进 `session_items`，也不借用用户 Turn 状态。P0 不决定 job 表、outbox 或双写实现。
- 先定义窄的候选提交与只读检索端口边界；第一阶段可用 fake / 同步人工审阅适配器验证领域规则，不运行模型 worker，不声称具备 durable async。
- 异步阶段开始前再确认耐久要求：若候选必须在重启后继续整理，则候选 admission 与 job admission 必须原子或采用经过验证的 outbox；若阶段只要求用户手动审阅，则不为未来可能性预建 job 存储。跨会话列出/取消任务、崩溃恢复等真实需求才触发独立 job 持久化设计，并与 session 两表契约另行评审。
- 决定跨 Bot 共享、worktree、Git 外目录、项目改名、workspace 删除、用户级 scope、备份/清除及加密策略。

**P1：可审阅的本地记忆 MVP（先验证记忆本身，不要求后台自动整理）**

- 建立专用持久化 memory store 与迁移；提供 CLI 查看、批准、编辑、删除、暂停/清空入口。
- 仅显式“记住/忘记”候选可写；每次变更有来源引用和版本，低风险自动提取暂不开。候选可待用户处理，不因 P1 没有 worker 而丢失或被误当成 active memory。
- Bot 读取自身 scope 的限额索引和只读详情；secret 扫描、路径/SQL 边界和过期事实提示有测试。

**P2：durable 异步 MemoryManager（作为明确的后续阶段，不提前造通用委派框架）**

- 在 P1 store 上实现窄的 durable job 队列；候选与 job 原子入队（同库事务或经测试的 outbox），定义领取/租约、scope 互斥、取消、关闭屏障、有界重试、幂等提交和进程重启恢复。
- turn 结束后异步整理候选；admission 成功即返回，不等待模型执行；先产出可供用户 review 的 memory diff，确认后应用。MemoryJob 生命周期与 Turn 分离，结果只更新 memory store / review 状态，不向用户会话注入 synthetic Turn。
- 后台 Agent 使用专属 internal source/context，无项目文件工具、无网络、无 delegate、无用户可见 transcript/event；任务失败不改变当前 Bot 回答。若未来需要它在会话中报告完成，另定义显式通知，不伪装成任务回答。
- 是否需要独立 memory 数据库、同库 job 表或 outbox，必须在 P2 按原子性、锁和备份边界作出实现决策；不能从 session 持久化提案中推定 job 可由 `session_items` 表达。通用 `SessionSupervisor` 仍不是此阶段前置。

**P3：受控自动学习**

- 基于采纳率、误记/过期/冲突、检索命中和 token/延迟指标评估低风险自动提交。
- 增加自动合并/过期与冲突提示，但始终保留版本来源、用户撤销和全量删除能力。
- 只有第二个真实领域消费者出现后，才考虑从 Coding 提升共享 memory 核心；不能预先建立通用 Agent Memory Framework。

### 8. 明确不做

- 不把 MemoryManager 注册为可 handoff 的普通 Bot；不改变 `TurnHandoff` 语义。
- 不让任务 Bot 任意编辑 active memory 或其他 Bot 的记忆。
- 不把 Session transcript/checkpoint 当长期记忆，不自动复制来源 Bot 的私有记忆给目标 Bot。
- 不在首期做团队远程同步、云端共享、向量数据库、全库跨项目搜索或开放记忆市场。
- 不把 agent 生成的 Markdown 当作无需校验的指令，不让记忆提升权限。
- 不以普通 `spawn` 或未等待 Promise 实现所谓可靠后台队列。

## 模块边界

- `coding/memory`（首个消费者阶段）：Coding 的候选触发策略、scope 绑定和 Agent 输入投影；不持有 SQLite/文件系统实现、不管理全局 worker。
- `core/transcript`：继续持有会话事实与 checkpoint；不写跨会话 ActiveMemory。
- memory store：持有候选、ActiveMemory、来源、版本与 job 的唯一事实；不持有 Bot prompt、Session transcript 投影或工具实现。
- MemoryManager worker：运行受限提炼与合并；只通过 memory port 读写，不调用普通 workspace 工具、不写用户 transcript、不发起递归委派。
- Coding host/CLI adapter：注入真实 store、后台调度器与用户 review 端口；不复制 Bot 授权或 memory 合并策略。
- 第二领域实际消费后再决定是否形成 `core/memory`；共享层不得反向 import Coding/Conversation。

## 曾考虑的替代方案

- **每个任务 Bot 直接写自己的 Markdown 文件：** 首期不采用。路径穿越、symlink、并发覆盖、遗忘级联、重复/矛盾、secret 检查和状态来源需要多写者一致实现；也很难给用户稳定的 diff/撤销。可参考 Claude Code 的目录隔离与文件索引，不能照搬其开放文件写入作为 Answra 首版契约。
- **单一全局 Memory Bot 共享一份记忆：** 不采用。Bot 身份与项目隔离丢失，审查/工程/测试偏好会混在一起，跨项目泄漏面扩大。MemoryManager 可以是一个后台执行器，但必须逐 job 绑定明确 ownerBotId 和 scope。
- **把记忆管理者作为 handoff 目标：** 不采用。记忆整理是异步维护副作用，不是用户当前任务回复；handoff 会把后台维护错误呈现为对话接管，并与记忆失败耦合用户任务成功。
- **同步每轮启动记忆 Agent 并等待完成：** 不采用。会增加主响应延迟、费用和取消耦合；后台任务应在明确边界异步运行，结果可 review。
- **立即实现通用 SessionSupervisor/子会话体系：** 不采用。该能力仍在提案中，且记忆 job 不需要通用 fan-out；先定义窄 memory job port，只有真实第二种后台任务需要复用时再抽象。
- **直接复用 ContextCheckpoint 作为永久记忆：** 不采用。checkpoint 是有损、按会话续跑的模型上下文摘要，没有 Bot scope、事实类型、来源撤回和跨会话冲突语义。
- **每次请求都加载全部记忆：** 不采用。记忆库会增长并引入陈旧上下文；首期限额索引 + 按需读取。复杂相关性模型选择在真实检索质量不足后再评估。
- **照搬 Codex 的用户级共享记忆：** 不采用为默认。Codex checkout 的 pipeline 很适合参考异步提取/整理和 job 锁，但 Answra 的产品需求是 per-Bot 隔离，范围模型不同。
- **照搬 Claude Code 的 TEAMMEM 云同步：** 不采用。需要账户、服务端、密钥扫描、冲突协议和团队治理，远超本地 Coding Bot 记忆 MVP。

## 验收标准

- 可观察结果：
  - `coding.engineer`、审查员、测试专家在同一 workspace 的记忆互不串读；不同 workspace 也互不串读。
  - handoff 后目标 Bot 不会自动获得来源 Bot 的 private memory；它只能读自己的记忆和明确授权的会话事实。
  - 用户能看到候选/已保存记忆的来源、scope 和状态，并可批准、编辑、拒绝、忘记、暂停及清空。
  - MemoryManager 延迟、失败或关闭不改变已完成的用户 Turn，不伪造任务成功，不丢 durable queued job。
  - 记忆文件/代码路径等事实过期时，Bot 会核实当前 workspace 后再依赖。
- 自动化验证：
  - scope/owner 绑定不能由模型输入越权修改；跨 workspace/Bot 查询 fail-closed。
  - 来源 session/message 校验、重复候选、幂等重试、候选拒绝、批准/撤回、冲突与 supersede、secret 过滤和删除级联。
  - 两个并发 job 更新同一 scope 时单写者/版本冲突测试；进程关闭、租约到期、重启恢复、取消和失败重试测试。
  - MemoryManager 不能注册/调用 workspace 工具、网络或递归 agent；其输出不能写入 transcript 或普通 Session 状态。
  - 读取注入限额、记忆不覆盖当前指令、用户忽略/忘记语义和过期文件核验测试。
- 需要的实机验证：
  - Windows 11 CLI Coding 下跨会话保存并召回 workspace + bot 记忆；handoff 后确认隔离。
  - 手动拒绝/编辑/删除记忆后新会话确认不再召回；同时验证 SQLite 锁、不可写路径和进程中断恢复。
  - 实测后台整理对主任务延迟、模型调用成本和用户可见 review diff 的影响；无实测前不启用自动提交。

## 风险

- 记忆会把一次错误推断放大到后续会话；默认候选、来源追溯、用户确认和可撤销是首期成本，不能以 prompt 纪律替代。
- workspace identity 的 symlink、Git worktree、仓库移动和 Windows 大小写语义若定义不清，会串用或丢失记忆。
- 记忆可能包含用户数据、源码片段或秘密；需要最小化抽取、secret 扫描、明确本地保存/备份策略和删除语义。
- Background worker 的 durability 需要真实持久化任务契约；Session turn journal 不能自动代表 job 已完成，scheduler 重启也不能重复应用半完成写入。
- 多 Bot 各自记忆若允许任意互读，会形成隐式共享；目录授权必须在 store/query 层执行，而不是只写 prompt。
- SQLite 现有会话库与 memory job/store 的事务边界、迁移 owner 和备份策略未定；实施前需另核 schema 与生命周期，不能把表直接塞进 `sessions.sqlite` 就假设原子。
- Codex 与 Claude Code 都有超出 Answra 当前范围的成熟机制；参考其分阶段 pipeline、scope、索引和安全测试，不等于本项目已有对应代码或可直接复用其实现。
