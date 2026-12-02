# Note：可部署演进的分布式 Agent 平台

状态：提案

## 问题

Answra 当前以 Windows 桌面助手为产品起点，Agent 已与 Electron 分离，CLI 与桌面复用 Agent 能力，Remote 支持 controller 连接一台运行中的 host。产品目标进一步扩展为：同一 Agent 能力可本地运行，也可运行在云端；部分工具可在云端，部分工具必须留在用户设备；最终可以改造成多租户企业网站。

当前分层让宿主替换和协议复用有基础，但还没有形成分布式运行平台：会话 SQLite 只适合本机 Node 宿主；运行队列、取消与事件订阅包含进程内状态；Remote 是单 host 会话连接，不是 worker 注册或任务调度；用户/租户授权和工具执行位置也没有平台级身份契约。ConversationStore 与 SessionItemStore 已是领域端口，但 SQLite 适配器通过共享连接和事务维护两类数据的一致性；服务端 adapter 必须保持同一事务不变量，不能只换数据库连接字符串。当前也没有本地 SQLite 到服务端数据库的迁移工具或 tenant-aware schema。若现在把这些差异散落进 Agent 领域，未来网站化会变成大规模重写。

2026-12-01 对照代码后的边界审计：

| 边界 | 当前事实 | 网站复用风险 | 处理时机 |
| --- | --- | --- | --- |
| Agent 组合入口 | CLI 从 `@answra/agent/composition` 组装 coding host；desktop 注入 store、catalog、session items 与宿主资源 | 有可复用组合入口，但尚无第三个 Web/API 消费者验证其注入面是否完整 | 增加 Web/API composition 时用独立宿主验证，不提前搬包 |
| 持久化契约 | `ConversationStore` / `SessionItemStore` 是端口；`SessionItemStore` 已由 Memory 与 SQLite 共用契约测试；SQLite `ConversationStore` 与条目实现共用同一数据库连接 | 仍缺 `ConversationStore` 跨 adapter 契约以及“两个 store 必须共享事务边界”的组合级证明 | 新数据库 adapter 前补齐；Web/API 前必须完成 |
| 主体与数据归属 | 当前 store 以 `conversationId` 定位，没有 tenant/actor 过滤契约；现有 `tenantId` / `actorId` 事件字段不是授权 | 新 Web/API 若直接透传 conversationId，会形成跨用户读取/删除风险 | 任何多用户 API、云端持久化之前必须先建立服务端认证主体和授权查询 |
| 工作区资源 | `workspaceRoot` 绝对路径进入 shared SessionSummary、Remote DTO、store/catalog、Agent 上下文和工具执行上下文 | 本机路径不是跨机器资源 ID；路径还可能暴露本地用户名/目录并被错误地当作远端授权依据 | Web/API 或远端 worker 接入前改为宿主内资源引用；本地 adapter 再把引用解析为路径 |
| 工具能力 | Agent 的工具注册与 profile 授权是静态的，但文件、shell 等内置工具直接按本地工作区执行 | 网站不能安全复用本地文件系统工具语义，也不能仅靠用户/模型参数选择执行位置 | Web/API composition 前定义 capability adapter 和主体授权；保持本地工具默认拒绝云端调用 |
| 运行所有权 | Scheduler、取消与帧订阅是进程内状态 | 单进程 Web 宿主可复用；多实例/重启后不能据此宣称可靠后台运行 | 首个需要多 worker 或重启续跑的产品需求出现时，再引入持久化 claim/lease |

以上审计没有发现 Agent 导入 Electron 或 desktop/CLI 包；Agent 内确有 Node 内置模块，集中在 Node-only 的 SQLite 持久化、文件/工作区工具及 skill/instruction 读取能力。这与 Node API server 复用 Agent 不冲突，但不能把 Agent 直接放进浏览器 bundle。真正的网站部署阻断点是授权、资源引用和持久化 adapter 契约，而不是“Agent 必须先变成浏览器可运行代码”。

## 涉及范围

- 代码/模块：`apps/agent`、`packages/shared`、`packages/remote`、`packages/remote-node`、未来 API/worker 宿主、desktop/CLI/mobile adapters。
- UI/进程/协议/持久化表面：Agent composition、Session/Task/Run 所有权、工具能力发现与授权、事件账本、租户身份、worker 部署拓扑。
- 相关 Note：
  - [产品方向与 Agent 底座](./2026-10-20-product-direction-and-agent-foundation.md)
  - [Agent 组装点与宿主传输](../../implemented/architecture/2026-10-17-agent-host-composition-and-transport.md)
  - [托管 Agent 执行事件 schema](../../implemented/architecture/2026-11-06-execution-schema-for-hosted-agents.md)
  - [平台无关的 Agent 任务中心](./2026-12-01-agent-task-center.md)

## 提案

### 1. 目标是本地优先、部署适配可替换的模块化 Agent 平台

当前产品继续以本地 Agent 为主，桌面端和 CLI 是首要宿主；采用模块化单体作为当前实现形态，同时让边界具备跨进程与跨机器传输的可能。目标是未来增加 Web/API 宿主时复用领域应用和 Agent runtime，仅替换身份、持久化、唤醒、通知及工具 capability adapters。用户期望未来可以用新宿主组合已有模块、快速部署网站；这要求明确的模块契约与组合根，不意味着任意模块可以不经授权随意互换。现在不按微服务拆分；未来只有在扩缩容、隔离、可用性或企业部署要求被真实验证后，才将现有模块部署为独立服务。

稳定的依赖方向为：

```text
客户端 (Web / Desktop / CLI / Mobile)
  → API / 身份与授权边界
  → 应用编排 (Conversation / Task / Admin)
  → Agent Runtime 与领域应用
  → 声明式工具调用端口
      ├─ 云端工具 adapter
      └─ 在线设备 capability adapter (Remote)

应用编排与 Agent Runtime
  → 持久化端口 → 本地 SQLite adapter 或服务端数据库 adapter
  → 事件端口   → 本地实现或服务端持久化事件账本
  → Blob 端口   → 本地文件 adapter 或对象存储 adapter
```

`apps/agent` 继续是运行时组合与领域能力的当前所有者。CLI 已通过 `@answra/agent/composition` 使用 coding host，desktop 通过公开入口使用 Agent host；后续增加 Web/API 宿主前，应先让它仅通过公开组合入口注入明确的运行时、存储与宿主端口。只有当现有包边界阻碍实际复用时，才按既有组装点 Note 调整包归属；目录搬迁本身不构成分布式能力。

目标组合方式是“一个领域应用 + 一组显式 adapters”：本地组合使用 SQLite、桌面通知和设备工具；网站组合使用服务端数据库、Web 身份和云端工具，同时可选连接用户设备 capability。组合由各宿主的 composition root 完成，业务模块不自行探测环境、连接数据库、读取全局配置或加载任意插件。每个可替换 adapter 都必须满足同一端口契约和一致性要求。

### 2. 状态与执行所有权必须先于部署形态明确

- **身份与授权**：所有服务端记录按 `tenantId` 与 `actorId` 隔离；本地单用户模式由宿主显式创建本地身份，不伪造为企业租户。API 边界解析认证身份并构造授权上下文，模型和客户端不能指定租户、工具授权或执行身份。
- **Task**：跨 Session 的用户意图、触发、调度状态、授权摘要、attempt 与结果引用由 Task Store 持有。任务由共享账本原子认领，不能只由某个宿主进程的启动扫描或内存队列拥有。
- **Session / Turn / Run**：Session transcript 的条目存储拥有 durable 对话事实；Run/Step 事件存储拥有执行事实；进程内 snapshot 和订阅只作可重建投影。一个活动 Turn 的并发所有权由共享存储中的 claim/lease 与 fencing 凭据决定，不能只依赖本地 mutex。
- **工具与副作用**：ToolRegistry 继续声明工具身份、输入 schema 与 Agent profile 授权；ToolExecutor 是按 capability 路由到本地设备或云端 adapter 的受限端口。每个 adapter 在执行时重新校验资源 scope 与授权。远程设备离线、能力缺失或授权撤回必须显式失败/等待，不回退到另一执行环境。
- **产物**：大文件、截图、录音和生成内容经 Artifact/Blob Store 端口保存；Task、Session、事件只引用受授权校验的 artifact ID，不把本机路径当跨部署资源标识。

以上是目标契约方向，不表示当前已有多租户鉴权、云端数据库、分布式 lease、对象存储、工具路由或跨设备任务派发。

### 2.1 聊天记录迁云与数据库替换

- `ConversationStore`、`SessionItemStore` 和会话目录查询端口是领域使用面；SQLite 与未来 PostgreSQL 实现属于宿主侧持久化 adapter。领域应用不接受数据库 URL、SQL client 或本地文件路径。
- 当前 SQLite 的 `sessions`、`session_items` 与会话条目游标需要在同一事务语义下更新。服务端 adapter 必须提供原子 append、`seq` 分配、Turn 收口、删除级联和迁移版本检查；不能把两个 store 接口分别接到无法共享事务的实现。
- 从本地 SQLite 迁移聊天记录到云端，需要显式导出/导入流程：校验源 schema 与迁移版本、映射到目标 tenant/user、保留 conversation/item ID 和 `seq`、在目标端事务导入、校验条目数量与游标，完成后再切换读写端。迁移前旧数据仍留在本地作为可恢复来源；不采用文件同步或后台双写作为默认迁移方式。
- 本地数据目前没有服务端 `tenantId` / `actorId` 所有权和访问控制。因此迁云前必须先由登录/API 边界确定数据归属，绝不能从模型、聊天内容或客户端任意字段推断租户。目标 schema 的隔离键与授权查询应在服务端 adapter 契约确定时一并设计。
- 新增另一种 database adapter 前，先以共享 store contract tests 验证它与 SQLite 的可观察行为一致；在 PostgreSQL adapter 与迁移工具出现前，不宣称聊天记录可直接迁云。

### 3. 云端 Agent 与本地 Agent 是执行位置，不是两套领域语义

同一个领域命令可由不同 Worker 执行。执行前由调度层依据明确策略选择位置：

- 云端 Agent 适用于不需要用户设备私有上下文、可使用云端授权工具、且策略允许云端处理的数据。
- 本地设备 Agent 适用于屏幕、键鼠、本地文件或用户选择不上传的数据；设备需在线，并向账户声明受限 capability。
- 混合任务拆成有依赖关系的阶段时，每个阶段都要有明确输入/输出、数据分类、授权和幂等语义；不能把整个任务 prompt 与全部上下文无差别广播给设备。
- Worker 注册信息只报告稳定身份、在线租约、协议版本与允许公开的能力元数据；密钥、系统权限和任意本地路径不进入注册目录。

运行位置由用户/企业策略、数据分类、能力匹配与在线状态共同决定。模型可以提出目标和工具调用，但不能自行提升权限、换租户或将私有数据改发云端。

### 4. Remote 与分布式任务调度分层

保留 `@answra/remote` 作为平台无关的设备连接、协议和会话能力；`@answra/remote-node` 作为 Node 宿主适配。它们不承担 Task 的唯一账本、租户鉴权、云端 worker 选主或任务重试策略。

未来增加服务端调度/设备目录时，通过显式 API/worker protocol 连接 Task Scheduler 与 Remote capability endpoint。远程命令包含 task/run/attempt 标识、授权范围、截止时间与幂等 key；执行结果回到持久化账本后再通知订阅者。断线后先查询同一标识的执行状态；不能因响应不确定而静默重发可能有副作用的调用。

### 5. 可靠性、安全与企业化前置

- durable 状态由数据库事务确认；跨实例事件通知只能作唤醒信号，丢失后可以从账本重建。对外发布事件使用 outbox 或等价事务协调，避免状态已提交但事件永远未发。
- 队列消息至少一次投递；消费方使用幂等键、lease 和 fencing token 防止旧 worker 的迟到写覆盖新所有者。不能宣称外部副作用 exactly-once。
- 每个 tenant 的数据查询、blob 读写、工具授权和审计记录都在服务端边界校验；租户 ID 不来自模型参数或 UI DTO。
- 事件与产物按 tenant/actor/resource scope 授权读取；日志不得记录凭据、完整私有提示词或无界工具输出。
- 企业网站需要单独的认证与组织/角色策略、审计、数据保留与删除、密钥托管、配额、速率限制、备份/迁移和运维指标。Execution schema 中的可选 `tenantId` / `actorId` 不能替代这些控制。

### 6. 从本机到企业网站的阶段

1. **本地边界清点**：持续审计 Agent composition、会话 Store、配置/凭据、工具授权和宿主生命周期；不得让 Electron API、CLI 进程对象进入 Agent 领域契约。已确认当前没有这些平台包/内置模块的直接导入；绝对工作区路径属于后续需替换的宿主资源引用，不在没有消费者契约时机械改名。保留现有本地行为。
2. **可替换持久化契约**：保留已存在的 `SessionItemStore` Memory/SQLite 共用测试；补齐 `ConversationStore` 的跨 adapter 可观察行为，以及会话记录和条目写入必须处于同一事务能力中的组合测试。明确分页/删除语义和错误边界；桌面与 CLI 继续使用 SQLite adapter。此阶段不新增服务器或任务功能。
3. **部署组合验证**：用一个最小 Web/API composition root 在单进程中复用 Agent 应用，先用测试 adapter 验证身份、store、模型和工具端口注入；不开放公开 SaaS，也不把桌面功能强行搬进浏览器。
4. **聊天数据迁云**：需求成立后新增 PostgreSQL adapter 与显式 SQLite→PostgreSQL 导入工具，验证本地/服务端数据语义、tenant 隔离、事务、备份恢复和切换回滚。
5. **服务端 worker 与设备能力**：只有当 Web 宿主需要持久在线任务或云端 Agent 时，再加入共享账本、lease/fencing、worker 调度和设备 capability endpoint；按真实负载再决定拆服务。

各阶段都应能独立交付，不以提前引入 Kubernetes、Kafka、Redis 或微服务作为架构完成度指标。服务端数据库初期优先选 PostgreSQL；是否需要独立消息代理按实测吞吐与隔离需求决定，不能先定技术再找用途。

## 模块边界

- `packages/shared`：稳定的跨进程身份、task/run/worker/capability DTO 与事件词汇；不放 provider、SQL 或平台实现。
- `apps/agent`（未来第二消费者出现后可迁移为 `packages/agent`）：Agent 领域执行、静态 Bot/Tool 授权、运行时组合；不 import HTTP server、Electron 或具体存储 adapter。
- `apps/desktop`、`apps/cli`、未来 `apps/server`：组合根与宿主适配；负责身份来源、能力端口、store adapter 和生命周期注入，不复制领域状态机。
- `packages/remote`、`packages/remote-node`：设备连接与远程协议；不变成通用任务调度中心或服务端数据库客户端。
- Store adapters：分别 co-locate 于真实宿主/存储消费者；实现领域端口和原子不变量，禁止领域层依赖具体 SQL 客户端。

## 曾考虑的替代方案

- **现在直接拆成 API、Scheduler、Agent、工具微服务：** 舍弃。当前没有服务端第二消费者及部署负载证据；会先增加网络协议、部署、观测和故障面。先冻结边界并以模块化单体实现，之后按瓶颈拆部署。
- **所有 Agent 都迁到云端，设备只做 UI：** 舍弃。屏幕、键鼠、私有文件和离线能力需要本地权限边界；云端不能安全替代这些宿主能力。
- **所有逻辑都留在设备，用 Remote 远控：** 舍弃。设备关机时无法持续运行任务；企业网站也需要集中身份、任务账本、审计和云端工具执行能力。
- **只把 SQLite 数据文件同步到云端并直接切换连接：** 舍弃。文件同步不提供 PostgreSQL schema 转换、事务语义、租户归属、并发协调和迁移校验；需要服务端 adapter 与显式导入/切换流程。
- **先把现有 Agent 代码搬进 `packages/agent`：** 舍弃。搬包不会产生远程存储或 worker 协议；遵循第二消费者门槛，在 API worker 确认复用后迁移。

## 验收标准

- 可观察结果：本地桌面/CLI 与未来 Web/API composition root 能复用相同 Agent 领域应用；持久化 adapter 可由 SQLite 替换为服务端数据库且保持同一 session/item 事务语义；聊天迁移保留 ID、顺序和归属；本地设备工具在云端策略下不会被隐式调用。
- 自动化验证：未来实现需要覆盖 adapter 契约、tenant 隔离、双 worker claim/fencing、重启与 outbox 恢复、远程重复命令、授权撤销、离线设备和 artifact scope；架构检查禁止领域导入宿主数据库/HTTP/平台 API。
- 需要的实机验证：网站化前需在独立服务端部署实测 Agent worker 与 API 独立重启、设备离线/重连、组织身份授权、备份恢复和数据删除；本提案阶段尚无此类实现验证。

## 风险

- “部署位置可替换”不等于所有工具可远程化；本地屏幕、键鼠、私有文件仍需要用户设备在线且授权。
- 本地和云端执行可能涉及数据跨境/隐私与企业策略；缺少明确数据分类和路由策略时必须拒绝云端路由。
- 数据库 lease 不能撤销已经发出的外部请求；需要 action receipt、幂等协议或人工核对来处理不确定结果。
- 本地单机产品与多租户企业 SaaS 的身份、升级、备份和安全运维要求不同，不能仅以新增 Web renderer 宣称完成转型。
- 为未来抽象过度设计会拖慢当前产品；每个端口和协议都必须由即将实现的真实消费者验证。
