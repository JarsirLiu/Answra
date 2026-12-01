# Note：平台无关的 Agent 任务中心

状态：提案

## 问题

用户希望 Answra 能在会话中创建持续跟进任务，由 Agent 记录独立进度摘要、定期回到上下文检查，并在适当时机主动报告进展。任务面板让用户查看、接手、暂停和归档任务。能力由本地 Agent 提供，CLI 与桌面端是不同宿主入口。

当前 Agent 已有 Session/Turn/Step 执行与会话恢复。恢复协调器按需修复某个 Session 的 transcript 并续跑 queued Turn；它不是跨会话任务目录、定时器或后台 worker。会话持久化提案把跨会话后台任务列为未来能力，并明确只有真实需要时才引入 `session_jobs` 读模型。Bot 长期记忆提案也要求异步 job 独立于用户 Turn，不能用 fire-and-forget 伪装 durable。

因此需先定义一个平台无关的任务能力：它管理哪些工作待做、谁有权执行、何时可领取、如何收口和恢复；产品 UI 与主动通知由各宿主适配。该能力同时要允许本地 SQLite 与未来服务端持久化 adapter，不将“桌面与 CLI 共享本机文件”固化为部署前提。云端 worker、设备 worker 与企业租户的完整目标见[可部署演进的分布式 Agent 平台提案](./2026-12-01-deployable-distributed-agent-platform.md)。

## 方向澄清（2026-12-01）

当前优先级是本地 Agent 和用户可见的任务中心，不以近期网站部署为验收目标。ASR、TTS、桌面采集等本地能力可以继续保持宿主适配；任务中心首版只依赖文本模型、任务存储和已有静态授权工具，不要求这些媒体能力云化。模块边界应避免把本地路径、Electron 生命周期或 SQLite 类型泄漏进任务领域，但不为尚不存在的网站消费者预造通用远程协议。

首个消费者明确为“会话中由用户提出、需要 Agent 在之后继续处理的任务”，不是记忆整理等内部后台 job。任务默认绑定发起会话；Agent 在用户指令下可通过受限工具提出任务，但不能把普通聊天自动变成任务。只有用户明确授权并经领域校验后才能进入自动调度。任务中心不是扫描聊天记录寻找隐含待办。

任务有独立于 transcript 的持续摘要和检查历史。摘要用于面板浏览，也作为用户明确交接给其他会话时的上下文入口；它不能替代原会话全文或被当作无损记忆。原会话删除或不可访问时，任务暂停，不再自动唤醒；用户可恢复原会话、显式交给新会话继续，或归档任务。会话可访问性是自动继续的前置条件。

当前会话删除实现会物理删除会话目录行和条目，因此已删除 transcript 不可恢复。任务交接必须支持创建新会话或选择已有会话，将任务摘要作为显式上下文交接；不能依赖恢复已删除的 origin session。当前代码的 `tool-approval-request` 是工具交互的事件/状态词汇，不等同于通用任务审批工作流；首版只需任务进入 `waiting-user` 并由用户在任务面板回复或处理当前动作，不设计审批人、审批链或策略系统。

任务导出不是跨设备实时同步。可移植任务包导入后，本地随机 session ID 不可直接复用；导入记录应暂停并进入“待分配会话”，由用户在目标设备新建/选择会话后显式恢复。默认包只携带任务定义、摘要、检查历史和必要文本引用，不携带密钥、授权、绝对路径或工作区文件。在线同步和冲突合并另行设计。

“周期检查”指任务的唤醒/复查计划，不等于预定义自动化脚本：到期后 Agent 回到关联会话检查任务，并根据目标、完成标准与权限决定报告、请求用户处理、继续工作或安排下一次检查。宿主启动时扫描到期任务，宿主存续期间按最近到期时间唤醒；应用退出期间不保证执行，到期任务留在持久化任务库并在下次启动时按补跑/过期规则处理。

工作流是任务可选的结构化执行计划，属于后续能力：可由用户创建，也可由 AI 提议或修改；工作流版本、每步状态与任务摘要/检查历史分开管理。AI 提议的新版本不能自动扩大工具权限或无人值守授权；启用需用户确认，运行时仍受 Agent 静态工具权限约束。

## 涉及范围

- 代码/模块（实施时）：在 `packages/task-center/` 建立独立、平台无关的任务中心产品模块，拥有 task application、生命周期、store/executor 端口与任务摘要/检查历史语义；不依赖 `@answra/agent`，也不先建 Agent 内的 `core/task`。跨领域运行机制由真实第二消费者验证后，再决定是否提取。
- UI/进程/协议/持久化表面：Agent 只是可选执行 adapter，宿主 composition 注入任务存储、执行器和唤醒策略；桌面 main 与 CLI 分别提供宿主适配；任务数据独立于 `sessions.sqlite` 的 Session/Item 语义。
- 相关 Note：
  - [会话持久化条目契约](./2026-11-23-session-persistence-contract.md)
  - [Session、Turn、Step 的职责边界](./2026-11-21-session-turn-step-boundaries.md)
  - [按 Bot 隔离的长期记忆与异步整理](./2026-11-29-bot-scoped-long-term-memory.md)
  - [Agent 模块组装点与宿主传输抽象](../../implemented/architecture/2026-10-17-agent-host-composition-and-transport.md)

## 提案

### 1. 任务是独立的持久化工作单元

任务记录表达一个可以跨 Session 存续的意图及其执行义务。首期独立放在 `packages/task-center/`，作为可复用产品模块；不属于 Agent runtime，也不进入 `conversation` transcript 或 `core/session`。任务模块通过窄 `TaskExecutionPort` 请求执行一次关联会话中的检查，具体 Agent/模型/人工执行 adapter 由上层提供。建议概念字段如下，具体类型、必填项和 schema 留到实现 Note 冻结：

```ts
interface AgentTask {
  taskId: string;
  ownerBotId: string;
  scope: { kind: "user" } | { kind: "workspace"; workspaceId: string };
  title: string;
  instruction: string;
  status: "active" | "waiting-user" | "paused" | "stalled" | "needs-session" | "completed" | "cancelled" | "archived";
  trigger: TaskTrigger;
  authorization: TaskAuthorization;
  originSessionId: string;
  activeSessionId: string;
  summary: string;
  completionCriteria: string;
  checkSchedule: TaskCheckSchedule;
  createdAt: string;
  updatedAt: string;
}
```

任务状态由 TaskStore 唯一写入。模型只能通过受限 task port 提交创建/更新意图；owner、origin/active session、workspace scope、授权和可用检查计划由 Agent application 从当前 Bot 与宿主上下文绑定，不能接受模型任意指定。任务状态表达用户能理解的任务生命周期；claim/lease 和 attempt 是运行子状态与执行记录，不暴露成含混的“审批状态”。模型根据会话与执行事实提出摘要更新，经应用校验后保存，并记录摘要所依据的会话/attempt 游标；摘要是压缩后的交接材料，不是事实账本。每次检查和执行尝试都单独记录开始、结束、发现、结果引用和错误类别。

`status` 表达用户可见生命周期；`nextCheckAt` 表达计划时间；claim/lease 和 attempt 表达某次内部运行。避免把“已安排”“正在执行”和“等待用户”塞进一个含义不清的状态字段。导入但尚未绑定本地会话的任务为 `needs-session`，绑定并由用户恢复后才回到 `active`。

### 2. Task、Session、Turn 各自负责什么

- **Task**：目标、完成标准、任务摘要、检查计划、授权、调度状态、检查/执行历史和结果。TaskStore 持久化并提供原子认领、租约过期回收、取消及幂等完成操作。
- **Session**：一次可供用户与 Bot 查看/继续的对话历史。任务默认绑定发起会话；用户明确接手后，active session 可切到新会话，来源会话仍保留为历史关联。原会话删除或不可访问会暂停自动执行，摘要不能假称恢复完整上下文。
- **Turn**：一次会话中的模型交互。任务执行可以选择创建专用执行 Session/Turn，也可以使用内部无 transcript 的执行上下文；不能把 task 状态塞入 user Turn 或伪造一条普通用户消息。
- **Task runner**：按 owner Bot 的静态定义、授权工具和受限上下文，在 active session 中执行一次任务检查/尝试。任务重试由 task scheduler 决定，项目控制的 Step/Turn 循环仍由现有 Agent runtime 负责。
- **Workflow（后续）**：任务执行计划的显式、版本化步骤；它不等于任务摘要或检查计划。AI 可提出新版本，但启用需用户确认，且步骤不能绕过 Bot/tool policy。

用户把任务分配到新会话时，task application 负责创建/选择会话并更新 active session 关联；以 task context 注入目标、完成标准和摘要。这不是自动复制 transcript。任务自身状态、会话绑定状态、检查周期和“某次工具动作需用户处理”必须区分。

任务状态和执行产物要能区分：task 完成不等于用户已读结果；通知投递失败也不应让已完成任务重新执行。宿主通知使用独立的结果/通知端口或可重试投递状态，不能回滚 task 业务终态。

### 3. Agent 提供机制，宿主提供唤醒与外部能力

任务领域不得 import Electron、Ink、CLI、desktop，也不直接弹窗、打印终端或运行平台定时器。建议的端口职责：

```text
TaskStore
  create / get / list / update / cancel
  claimDue(workerId, now, lease)   原子领取到期工作
  renew / complete / fail / release

TaskRunner
  execute(task, attempt, abortSignal) -> result

TaskHostPorts
  now() / requestWakeup(when) / reportTaskUpdate(update)
```

`TaskStore` 是唯一状态来源；`claimDue` 返回的 claim token/lease 是运行中状态的显式凭据，worker 只能凭有效 claim 更新任务。`now()` 来源于宿主系统时钟并可在测试中注入。`requestWakeup` 是尽力唤醒提示，不是 durable 真相；即使宿主漏掉提示，下一次应用启动也必须能从 TaskStore 找到到期任务。`reportTaskUpdate` 只报告真实任务事实，由宿主决定呈现方式。

桌面端和 CLI 各自启动 Agent composition 并注入 store、时钟、唤醒器及报告端口。两宿主若同时运行，store claim 必须阻止同一任务被并行执行；仅在每个进程内加 mutex 不够。共享本地 store 的位置、文件锁/SQLite 事务和多进程迁移 owner 要在实现契约中确定。

### 4. 扫描是调度，不是从聊天猜任务

Agent host 启动或收到唤醒时执行有界调度轮次：读取到期任务，原子 claim，按并发上限运行，保存结果，继续读取下一页。任务库才是任务存在的证据。不能扫描 transcript 并让模型推断“可能还有任务”，因为这会把聊天内容变成隐式队列，无法给出可靠的去重、取消、授权和恢复语义。

每个宿主必须定义唤醒生命周期：

- CLI 前台运行时可在启动后扫描，并在进程存续期间按最近到期时间设置 timer；退出时释放或等待 lease 按策略到期。
- 桌面端可在 Agent host ready 后扫描，并在进程存续期间唤醒。是否允许最小化后台运行由 desktop 生命周期决策决定，不由 Agent 假设。
- 应用完全退出时不承诺执行。首版采用“应用运行期间调度；退出期间到期的任务在下次启动后补跑”的语义。若未来要求关闭应用后准时执行，另立 OS scheduler/常驻服务设计。

首期检查计划支持一次性 `runAt` 与固定间隔周期，并定义暂停、下次检查时间和错过触发策略。周期检查表示“再次让 Agent 检查任务”，不代表每次都执行写操作。自然语言日期解析、任意 webhook/事件订阅、模型自主反思式扫描不属于首期。

### 5. 执行、授权与主动联系用户

创建任务不等于授予无限期执行权。TaskAuthorization 必须由创建入口从当前 Bot/tool policy 和用户明确指令计算，至少区分：

- 可执行动作与资源范围（例如允许读取某工作区，是否允许写入）；
- 触发时是否可无人值守执行，还是必须等用户确认；
- 到期后是否允许补跑，以及任务过期/数据变化时如何处理。

每次执行重新校验当前 Bot 能力和授权是否仍有效；授权撤销、workspace 不可用或任务内容引用已失效时 fail closed，转 `waiting` 或 `failed` 并报告原因。任务工具仍通过 Agent 静态注册与 profile 授权，不因任务入口绕过白名单。涉及外部副作用的工具按各自确认契约执行。

首版不要求通用审批服务。如果任务运行遇到 Agent 当前工具契约已经支持的单次确认，则沿用该工具确认路径；否则任务暂停为 `waiting-user`，面板呈现需要用户回复或选择的具体问题。等待答复时不重复唤醒，答复后由应用恢复任务。只有出现多审批人、审批链或规则配置的真实需求时，才单独设计审批产品能力。

Agent 产出的“任务状态更新”不等同于联系用户。报告端口向宿主提供结构化事实（状态、摘要、是否需要用户动作）；桌面可做通知，CLI 可在仍运行时输出或在下次启动列入 inbox。宿主必须有交付/已读策略，避免每次启动重复弹出同一结果。主动联系能力与“应用已关闭时运行”是两个独立问题，不能以任务扫描代替通知系统。

### 6. Durable store 与恢复

任务需跨 CLI/桌面端并能跨进程重启，因此内存队列不满足目标。实现阶段选择专属 task SQLite 数据库或与共享本地数据目录关联的专属数据库，并使用 append-only migrations；不把 task 行加入 Session 的 `state_json` 或 `session_items`。执行尝试、claim/lease、幂等 key 与必要结果摘要由 TaskStore 一处事务维护。大结果保存在受控 artifact store 时，任务记录只保存引用，不能另造一个未协调的权威副本。

“共享”需区分同一数据目录内桌面/CLI 共用任务事实，和跨设备互通。首版只承诺本地宿主共用与显式任务包迁移，不承诺实时多设备同步。导出包用稳定 bundle/task identity 做重复导入检测；导入不能复用外部设备随机 session ID、路径或授权，必须暂停并绑定目标设备上的会话。重复导入由用户选择更新、另存副本或取消。

原子边界至少覆盖：

1. 创建任务与进入可调度状态；
2. 多进程竞争时仅一个有效 claim；
3. lease 到期后的再次领取与 attempt 计数；
4. 同一 attempt 重复完成不会重复应用任务结果；
5. 取消与 claim/执行并发时，迟到的执行结果不能覆盖取消；
6. 应用退出后，running 任务经 lease 恢复为可领取/需审阅状态，不假设被杀掉的外部副作用可安全重试。

外部副作用无法由 SQLite 事务回滚。默认重试仅适用于明确幂等或可验证未执行的动作；其他任务恢复后进入 `waiting`/审阅态，不静默重放。创建/调度变更若需唤醒多个宿主，应以数据库中的到期时间为真相；唤醒信号可合并、丢失后由下次 scan 修复。

## 模块边界

- `packages/task-center/` 是与 Agent runtime 解耦的任务产品模块；第一版的状态机、任务摘要、检查策略、TaskStore/ExecutionPort 都归该包。它不得依赖 Agent、desktop、CLI 或具体数据库。
- Agent runtime 通过上层 adapter 实现 `TaskExecutionPort`，负责按 sessionId 恢复会话并提交明确的 task-trigger；宿主负责创建/选择交接目标会话。任务包只保存会话关联与执行结果，不知晓 Agent 内部 API。
- `core/session` 继续拥有 Session/Turn 恢复，不负责扫描或调度任务。任务触发必须经会话应用入口提交明确的 task-trigger input，而不是伪造 user message；实施前需验证该入口能在同一会话上下文中运行。
- TaskStore 拥有 task/attempt/claim 的持久化状态；不写 transcript、不维护 UI 通知已读状态。首版使用独立的 `tasks.sqlite`（或独立 task store 目录），不在现有 `sessions.sqlite` 添加业务表或改会话迁移。
- 任务中心本身由消费方独立创建；首期 Agent/宿主可选择组合它，未接入时 Agent 正常运行。协议若需要跨 worker command/frame 暴露，按首个宿主交互建立 task 专用 DTO，不直接暴露内部 Task 类型。
- 首期 CLI/desktop adapters 可提供同一用户数据目录下的 SQLite 实现、进程生命周期唤醒和输出端口；TaskStore contract 不暴露 SQLite/本地路径语义。未来服务端 adapter 使用共享数据库的原子 claim/lease；多租户身份由 API 宿主绑定，不能来自模型参数。通知展示、设置页/命令与任务管理 UI 归宿主。
- 可回退性是结构要求：Task 域、SQLite adapter、task 专用 worker/IPC DTO 与面板组件必须 co-locate 或有明确单点入口；宿主只通过可移除的 composition wiring 依赖它。不能改写 Session/Turn 核心 schema、既有条目语义或通用 scheduler 来承载任务。
- 关闭任务中心时，宿主不启动 task scheduler、不读取或改写会话、不产生任务副作用；现有会话照常工作。移除代码不会自动删除 `tasks.sqlite` 或导出包，数据清理由显式数据管理动作完成。追加式迁移一旦发布不可通过删除迁移文件回退；独立数据库使旧文件可隔离保留、备份或由用户明确清除。
- 回退按层进行：先关闭宿主 composition 中 `tasks` 注入并禁用 task UI/命令入口；若已发布过 task schema，保留 `tasks.sqlite` 原样作为孤立数据或备份后按用户明确要求清除，绝不让降级版本尝试打开未知 schema，也不把任务行迁回 `sessions.sqlite`。确认无需兼容后再移除 task 域、adapter、DTO 与 UI。重启后的会话功能不依赖任务库存在。重新引入时由 task store 自身迁移继续读取其版本。
- 若第一消费者只是 memory consolidation，遵循其 Note 的窄 MemoryJob port；不为其预先建设通用任务系统。若“待办管理”和“异步任务”都确认需要跨会话管理，先冻结共同实体和一致性要求，再提取共享层。

## 曾考虑的替代方案

- **把待办写成 Session item 或 synthetic user Turn：** 不采用。待办可能没有会话、需要跨会话取消/查询，而且 synthetic Turn 会把后台工作的输入伪装成用户消息，污染 transcript 与 Turn 来源语义。现有持久化 Note 的 `kind: job` 是未来可选表达，不代表当前已实现。
- **启动时扫描所有对话，再让模型决定要做什么：** 不采用。历史记录不是任务目录，无法保证扫描完整性、去重、撤销和权限边界；扫描成本也会随 transcript 增长。只调度用户或领域明确创建并持久化的任务。
- **首期只做内存队列：** 不采用作为“可跨宿主任务中心”的交付。它会在进程退出时丢失任务，无法满足用户提出的持续处理目标。若后续只是单进程、短时、可丢弃的辅助工作，可独立用内存队列，不宣称 Task Center。
- **把通用 Scheduler 立即放入 `core`：** 当前不采用。仓库要求等第二个真实消费者再抽象；已有 memory Note 也要求先定义窄 job port。首个领域打通之后，再由第二个领域验证哪些机制确实共享。
- **让 Electron/CLI 各自维护两套任务状态机：** 不采用。平台差异只影响唤醒和呈现；任务身份、认领、重试、取消和恢复必须由共享 TaskStore/Agent 机制持有，否则双宿主会重复执行或显示冲突状态。
- **把本地共享 SQLite 作为 TaskStore 的永久实现约束：** 不采用。它适合桌面/CLI 首期验证，但不能承载多机器多租户的原子协调；TaskStore 的行为契约必须由本地 adapter 与未来服务端 adapter 分别验证。
- **使用系统级后台服务保证应用退出后准时执行：** 首期不采用。它增加安装、升级、权限、跨平台及 Agent runtime 生命周期成本；当前任务中心目标不等于要求应用关闭后执行。若后续成为硬需求，再用独立 Note 评估 OS scheduler 或常驻服务。
- **为了任务中心先把 ASR/TTS 等本地媒体能力服务化：** 不采用。首期任务是文本 Agent 工作流；媒体能力继续留在各自宿主适配边界，只有真实远程消费者出现时再评估独立迁移。

## 分阶段方案

**P0：冻结首个任务消费者与可执行边界**

- 第一消费者就是会话中用户明确创建的 Agent 跟进任务；定义 origin/active session、owner Bot、授权、完成标准、任务摘要与检查历史、检查计划、会话删除/交接语义和用户可见结果。
- 明确哪些任务可无人值守执行，哪些任务只能提醒/等待确认；任务执行沿用现有 Agent/Bot 静态工具授权，不因定时触发扩大权限。
- 先在 `packages/task-center/` 用 fake store/execution port 验证创建、查询、取消、触发、进度与终态投影；此阶段不触碰 Agent `core/session`，不声称 durable，也不建通用 worker。
- memory consolidation 等内部后台 job 不作为首个消费者，也不据此提前抽象共享调度框架。

**P1：持久化任务账本与任务面板**

- 建立独立 task SQLite 文件与 append-only migration；实现创建、查询、编辑、暂停、取消、完成、归档、会话关联、任务摘要和检查历史。不得在 `sessions.sqlite` 增表或改变 transcript migrations。
- 面板按进行中/待用户处理/已完成/已归档展示；支持打开关联会话、明确交接到新会话、恢复或归档停滞任务。
- 摘要更新记录更新时间及其依据的会话/attempt 游标，允许用户回到原会话查看细节。
- 提供版本化任务包导出/导入；导入默认暂停并等待分配本地会话，重复 bundle 由用户决策，不自动创建第二份调度任务。
- 用户可从任务面板创建新会话或选择已有会话接手任务；系统注入目标、完成标准和摘要，并记录新的 active session 关联。

**P2：应用运行期间可恢复周期检查**

- 加入原子 claim/lease、有限并发、attempt、关闭屏障、重启恢复、幂等提交和人工审阅状态。
- 注入一个已存在、静态授权的 task runner；支持一次性/固定周期检查与启动补扫，应用退出期间不执行，到下次启动按错过触发策略处理。
- 每次检查通过 task-trigger input 回到 active session；更新摘要、检查记录、下次检查时间，并区分仍在跟进、需要用户处理、完成和会话不可用。
- 在 CLI 与桌面两个宿主分别验证本地数据库并发启动时不重复 claim；任务报告经宿主端口投递。TaskStore contract 不含路径和 SQLite 类型，以便后续由服务端数据库 adapter 实现。

**P3：工作流与主动报告扩展**

- 根据真实需求增加日历周期、领域事件触发和结构化工作流；为每种触发定义去重 key、时区、错过触发、暂停和删除行为。
- AI 可在任务内提出/修改工作流草案；用户审阅版本差异并确认启用。运行时固定工作流版本，权限取工作流声明、Bot 静态授权与任务授权的交集。
- 评估 OS 后台执行与宿主 inbox/通知去重。只有系统级可用性需求成立时才评估常驻服务。
- 第二种真实后台任务消费者出现后，回看窄 port 是否稳定，再决定抽取 `core/task` scheduler/runner。

## 验收标准

- 可观察结果：任务面板能查看目标、完成标准、任务摘要、最近检查、下次检查、状态和会话依赖；重启后能发现到期任务并通过非 user 输入触发 active session；切换会话须明确交接；删除会话会暂停任务；导入任务等待绑定本地会话；报告结果不会伪装成用户消息。
- 自动化验证：并发 claim 单赢家；租约回收、迟到结果、取消竞态、重启恢复、重复触发幂等、权限撤销、过期任务和外部副作用不安全重试均有行为测试；任务层不 import Electron/CLI/UI。
- 需要的实机验证：分别在 CLI 与 Windows 桌面端验证创建任务、退出/重启、到期补扫、取消与结果呈现；若未来承诺应用退出仍执行，需另在目标系统验证安装、升级、注销/重启和权限行为。

## 风险

- `scope`、workspace 身份和 owner Bot 定义不清会造成任务串项目或由错误 Bot 执行。
- SQLite 只能原子管理本地事实，不能让外部文件、网络或系统工具副作用 exactly-once；恢复策略必须按工具幂等性决定。
- 桌面端和 CLI 同时运行需要跨进程 claim 与 schema migration 协调，不可只靠进程内锁；未来多实例服务端还需要数据库 lease/fencing、租户隔离与跨进程事件恢复，当前 Note 不代表这些已实现。
- 自动补跑可能在任务上下文已变化时做出过期操作；创建任务时必须定义有效期、重新校验条件和需要用户确认的边界。
- “主动联系用户”需要宿主 inbox/通知的投递与已读状态；Task 完成状态本身不能证明用户收到或读过消息。
- 任务摘要可能遗漏 transcript 细节；必须展示更新时间与依赖会话，且允许用户回到原会话。摘要不能成为删除原始会话后自动执行高影响操作的充分授权。
- 会话删除、跨会话接手和定期检查是不同转换，必须分别记录，避免用户以为任务已停而 Agent 仍继续执行。
- AI 可编辑工作流会改变任务行为；版本审批、运行中版本固定和授权交集是上线前置，不能先实现“模型改配置后自动执行”。
- 数据库目录、任务编辑冲突策略和具体授权粒度仍需在首个宿主与任务面板契约中确定。
