# Note：AGENTS.md 从正文注入改为索引注入，并作为可整体卸载的独立模块

状态：已实施

## 问题

AGENTS.md 现在是「每一步读全文、拼进 system」的自动加载：

1. `createInstructionLoader(...).load()` 在每次 `prepare()` 读盘（`apps/agent/src/core/instruction/catalog.ts:38`）；
2. `renderInstructionContext()` 把正文渲染成 `## AGENTS.md` 段（`apps/agent/src/core/instruction/guidance.ts:8`）；
3. 结果在 `apps/agent/src/bots/coding/agent.ts:96`、`apps/agent/src/bots/general/agent.ts:134` 拼进 system。

本仓库实测（coding 首请求，无历史）：

| 段 | 字符 | 估算 token | 占 system |
| --- | --- | --- | --- |
| AGENTS.md 正文 | 19,589 | 8,973 | 65% |
| 7 个工具描述 + schema | 13,126 | 3,548 | 34%（相对 system） |
| skill 索引 | 1,918 | 963 | 9% |
| policy.systemPrompt | 175 | 146 | 1% |
| 运行环境 + 工作区 | 299 | 158 | 1% |
| **system 合计** | 21,989 | 10,241 | |

这带来四类问题，都不是文案问题，而是**加载策略**问题：

1. **策略负担没有上限。** 正文要进 system，宿主就必须回答：总预算是多少、超限是截断还是整份跳过、多文件谁优先、单文件多大算异常。现在只回答了最后一个（`INSTRUCTION_FILE_MAX_BYTES = 256_000`，`apps/agent/src/core/instruction/contracts.ts:17`），其余全部悬空，每加一个仓库就要重新讨论一次。
2. **自动加载隐含「工作区 = 工作范围」。** 工具只把工作区当默认基准，并不封访问边界；本仓库的会话里读 `D:\apps\codex`、`D:\apps\opencode` 是正常操作。此时注入的是**起点项目**的规则，代价是 9k token 加一次错误引导。
3. **每步重读全文使 system 前缀不稳定。** 文件改一个字，下一步整段 system（含 tools）缓存失效。
4. **既不可见、也不可卸载。** 祖先链之外的 AGENTS.md 不可见；同时这段逻辑深度嵌在 Agent 装配里，没有「整体停用」的办法。

核心判断：AGENTS.md 不该承担强制职责。它的强制力靠的是「模型一定看到」，而这是一条概率假设；真正可靠的门禁是可执行、会失败、有退出码的检查（`pnpm verify`、husky pre-push、CI 的 `notes:check`）。把约定降级为「可发现」，把强制力交还给工具，才是可长期维护的分工。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/instruction/`：`contracts.ts` 改为 `InstructionIndex` + `InstructionLoader`，去掉 `content` 与 `globalFile`；`catalog.ts` 只 `stat` 并比较元数据；`guidance.ts` 渲染索引块；新增 `notice.ts` 渲染变更提示。
  - `apps/agent/src/core/context/reminder.ts`：新增通用「提醒追加到当步用户消息」原语，`currentTime.ts` 改为复用。
  - `apps/agent/src/bots/coding/agent.ts`、`apps/agent/src/bots/general/agent.ts`：去掉 `globalFile` 默认值，system 拼索引、messages 挂提示。
  - `apps/agent/src/host.ts`、`apps/agent/src/coding/host.ts`：移除 `globalInstructionFile` 参数及其透传。
  - `apps/cli/src/main.ts`、`apps/cli/src/remote/host/commandPort.ts`：移除全局文件注入。
  - `apps/cli/src/config/instructionFile.ts`：删除整个文件。
  - `apps/desktop/src/main/conversation/workerTransport.ts`、`worker.ts`、`agent/agentWorkerHost.ts`：移除 `globalInstructionFile` 选项、`argv[7]` 槽位与启动参数。
  - `apps/agent/test/core/instruction/*`：按新契约重写。
  - `apps/agent/test/core/agent/systemPromptToolBoundary.test.ts`：继续作为 system 提示词守卫，不因本变更放宽。
- UI/进程/协议/持久化表面：无。不新增 IPC、事件、DTO、schema 字段、数据库表。
- 相关 Note：
  - [工具能力引导归工具描述，系统提示词保持工具无关](../../implemented/architecture/2026-12-04-tool-capability-guidance-boundary.md)
  - [会话上下文摘要压缩与旧上下文归档](../../proposed/architecture/2026-11-13-conversation-context-compaction-and-archive.md)
  - [256k 上下文预算与旧工具结果清理](2026-11-13-context-budget-and-tool-result-clearing.md)
  - [产品方向与 Agent 底座](../../proposed/architecture/2026-10-20-product-direction-and-agent-foundation.md)

## 决定

### 1. 注入形态：system 只放索引，正文由模型自己读

```text
<available_instructions>
  <file path="D:/apps/Answra/AGENTS.md" />
  <file path="D:/apps/Answra/packages/AGENTS.md" />
</available_instructions>
修改文件前先阅读上面列出的 AGENTS.md；其中的项目约定优先于默认习惯。
```

- 条目只有一个字段：`path`。**不带 scope、不带 size、不取标题**——它们都要么需要读文件，要么引入一套需要维护和解释的词汇，而模型的动作只有「读这个文件」。
- 顺序即优先级：沿用发现顺序（项目根 → 工作区），「越靠后越具体」由顺序表达，宿主不判定谁覆盖谁。
- 发现边界不变：会话在哪个目录启动，就从最近的 `.git` 根读到该目录（`apps/agent/src/core/workspace/projectRoot.ts:29`）。子目录不扫描，其他仓库不索引。
- **不再有全局文件。** 产品面向所有使用者，安装时写一个用户级 `AGENTS.md` 并把所有人共用的约定塞进去，既不是用户的意图，也没法维护；用户级约定应该由用户自己用 workspace 里的文件表达。

### 2. 变更检测：每步 `stat`，提示放在用户消息里

- 只比较 `mtimeMs` + `size`，不比较内容，不缓存正文。
- 变化时产生一条提示，追加到**当步的用户消息**，不进 system：

```text
<system-reminder>
# agentsMdChanged
AGENTS.md 已更新：D:/apps/Answra/AGENTS.md
你在本会话读过的版本已过期，动手前重新读取。
</system-reminder>
```

多个文件同时变化时，路径用 `、` 连接，只产生一条提示。

放在用户消息而非 system，是因为改 system 会让整段 system + tools 前缀失效；追加到用户消息则零影响。Answra 已有同一形态的先例：当前时间提醒就是这么追加的（`apps/agent/src/core/context/currentTime.ts`、`apps/agent/src/core/agent/currentTimeContext.ts:13`）。

### 3. 随本次变更删除的策略

| 删除项 | 原因 |
| --- | --- |
| 全局 `AGENTS.md`（`%APPDATA%\Answra\AGENTS.md` 及宿主注入链路） | 面向所有使用者的产品不该在安装/启动时替用户建立一个全局约定文件；用户级约定用工作区文件表达 |
| 单文件 256KB 上限与「整份跳过」 | 宿主不再读正文，读取上限归工具 |
| 总预算 / 截断 / 优先级规则 | 全部不存在了 |
| 正文拼接与 `## AGENTS.md` 前言 | 改为索引块 |
| `InstructionFile.content` 字段 | 只保留路径 |

### 4. 明确不做

- 不做跨目录索引、不做递归扫描、不做工作区外仓库的自动发现。
- 不做文件 watcher（每步 `stat` 已足够，不需要秒级）。
- 不做 diff（需要保留旧正文，等于把复杂度请回来）。
- 不做持久化、不发事件、不写 transcript。

## 模块边界

### 唯一公开面

`apps/agent/src/core/instruction/index.ts` 只导出两件事：

```ts
export interface InstructionIndex {
  /** system 片段；没有任何文件时为空字符串。 */
  readonly system: string;
  /** 本步检测到变化的路径；没有变化时为空数组。 */
  readonly changed: readonly string[];
}

export function createInstructionIndex(options?: {
  readonly onWarning?: (message: string) => void;
}): { load(workspaceRoot: string | null): Promise<InstructionIndex> };
```
装配方（`bots/*/agent.ts`）只拿这两个字段，不感知发现规则、不接触文件系统。

### 依赖方向

- 只依赖 `apps/agent/src/core/workspace/projectRoot.ts`；不 import Agent、领域、宿主或配置包。
- 不写 transcript、不创建 run、不发事件、不落盘。
- 全部新增状态是进程内 `Map<path, { mtimeMs, size }>`，进程结束即消失。

### 可卸载契约（本 Note 的核心约束）

将来「AI 多目录工作」需要替换机制时，删除必须无残留：

1. 删除 `apps/agent/src/core/instruction/` 整个目录；
2. 移除 `apps/agent/src/bots/coding/agent.ts`、`apps/agent/src/bots/general/agent.ts` 的 `instructions` 参数与 system 拼接行；
3. 移除 `apps/agent/src/host.ts`、`apps/agent/src/coding/host.ts` 里的 loader 创建；
4. 移除 `apps/cli/src/main.ts`、`apps/cli/src/remote/host/commandPort.ts` 的注入；
5. 移除 `apps/desktop/src/main/conversation/workerTransport.ts`、`worker.ts` 的 `argv[7]` 槽位与选项（本次已无人传入，属于残留清理）。

硬约束：

- 不得为这一模块新增持久化、事件、IPC、schema 字段或数据库表；
- 不得让其他模块依赖它的内部结构（只能通过 `core/instruction` 的导出入口）；
- 卸载后行为必须等价于「这个会话没有 AGENTS.md」，不允许出现半开状态（例如索引消失但变更提示还在）。

满足这三条，删除时不需要数据迁移，也不需要兼容旧行为。

## 移除内容

本次同时删除一项既有能力：**用户级全局 `AGENTS.md`**。

| 移除项 | 原位置 |
| --- | --- |
| 全局文件路径解析 | `apps/cli/src/config/instructionFile.ts`（整个文件） |
| CLI 注入 | `apps/cli/src/main.ts:21,109` |
| CLI 远程 host 注入 | `apps/cli/src/remote/host/commandPort.ts:21,71` |
| Agent host 参数 | `apps/agent/src/host.ts:91,129,174`、`apps/agent/src/coding/host.ts:37,98,105` |
| Bot 工厂默认值 | `apps/agent/src/bots/coding/agent.ts:47`、`apps/agent/src/bots/general/agent.ts:82` |
| 桌面 worker 参数槽 | `apps/desktop/src/main/agent/agentWorkerHost.ts:82`（启动参数）、`conversation/worker.ts`（`argv[7]`）、`workerTransport.ts`（选项与透传） |

不兼容旧行为：不从旧的全局文件迁移内容，也不保留读取路径。用户如果确实需要跨项目复用约定，应把它放进各项目自己的 `AGENTS.md`。

## 重新引入条件

只有同时满足以下两条，才重新考虑用户级约定文件：

1. 存在**跨项目、跨仓库**复用同一份约定的真实需求，并且有多个用户提出，而不是为了给某个仓库省一次粘贴；
2. 它有明确的归属与呈现方式（例如设置界面上用户可见、可编辑、可删除的条目），而不是安装或启动时悄悄生成的文件。

重新引入时不得回退到「注入到 system 正文」，必须走本 Note 的索引机制或其后继机制。

## 曾考虑的替代方案

- **自动加载 + 总预算与截断（codex 式）。** codex 用 `project_doc_max_bytes`（默认 32 KiB）限制项目文件总量，超限截断并告警，不信任项目直接不加载（`codex-rs/core/src/agents_md.rs`、`codex-rs/config/src/config_toml.rs:76`）。舍弃原因：本仓库单文件 22KB 已接近 32 KiB，这个数值起不到约束作用；压到 16 KiB 就必须先改仓库文档，等于用产品机制倒逼文档治理，把成本转嫁给使用者。而且预算、层级、截断三套规则要长期维护，正是本次要消除的负担。
- **保持自动加载，变更时追加 diff 消息（opencode 式）。** opencode 用文件 watcher + 内容寻址 hash + blob 表 + 压缩换 epoch 重放（`packages/core/src/session/instruction-state.ts`、`packages/core/src/config/plugin/instruction.ts`），正文留在 system，变更以统一 diff 追加。舍弃原因：需要持久状态与事件投影，卸载时无法干净删除；本仓库已有压缩与条目化基础设施，再叠一套内容寻址的收益与成本不成比例。
- **完全懒加载，system 完全不提。** 模型不会主动读取一个它不知道存在的文件，等于实际放弃 AGENTS.md。舍弃。
- **索引 + 按需探测子目录。** 在工具访问某目录后 `stat` 同目录的 AGENTS.md，命中就补进索引。舍弃（本版）：索引行会随步数变化，反复打断 system 前缀缓存；而且「子目录覆盖」与「多目录工作」是同一个未来问题，应该一起设计，不应现在临时补一块。

## 验证

- 自动化：
  - `apps/agent/test/core/instruction/instructionContext.test.ts`：项目根 → 工作区顺序的索引快照（只有 `path`、无正文）、无 `.git` 不越界、无工作区/无文件返回空索引、1 MB 文件仍被索引（证明不读正文、无大小上限）、`size` 变化只报一次 `changed`、删除文件后索引消失且不报变化。
  - `apps/agent/test/core/instruction/instructionPromptIntegration.test.ts`：coding 与 conversation 的 system 含 `<available_instructions>` 路径且不含正文；文件变化后下一步用户消息出现一次「已过期」，下一步不再出现。
  - `apps/agent/test/core/context/currentTime.test.ts`：作为 `appendReminder` 抽取的回归保护，未改动断言。
  - `apps/agent/test/core/agent/systemPromptToolBoundary.test.ts` 保持通过。
  - `pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/cli typecheck`、`pnpm --filter @answra/desktop typecheck` 通过。
  - 全仓库搜索确认 `createInstructionLoader`、`renderInstructionContext`、`INSTRUCTION_FILE_MAX_BYTES`、`resolveCliInstructionFile`、`globalInstructionFile` 已无源码引用。
- 待实机验证：
  - 在本仓库跑 5 个任务（多文件重构、跑测试并修复、含 MCP 工具的调用、需要问人的歧义任务、压缩后继续），记录模型是否在**首次编辑前**读取了 AGENTS.md，得出漏读率。该数值作为未来是否升级为「按需探测子目录」的依据，不作为本次上线门槛。

## 后果与防回退

- **system 不再承载规则正文。** system 只增加一个几行的索引块；改动 AGENTS.md 不再使 system + tools 前缀失效。代价是模型必须自己读文件。
- **漏读。** 门禁从「保证模型看到」降为「概率看到」。接受的代价，因为强制力本来就应该由 `pnpm verify`、husky、CI 承担；但如果将来出现「模型绕过门禁并声称通过」的实际案例，应优先加强工具侧校验，而不是把正文塞回 system。
- **`stat` 精度。** 只比较 `mtimeMs` + `size`，理论上存在内容变化而元数据不变的情况（拷贝保留时间戳）。误报或漏报都只影响一行提示，不影响正确性。
- **读到中间版本。** 提示只声明「已过期」，不保证模型一定重读。
- **前缀抖动。** 索引条目新增或移除会改变 system 前缀，造成一次缓存 miss；只在文件出现或消失时发生，可接受。
- **未来能力缺口。** 本方案没有解决多目录工作，只是把「注入错误项目的规则」这件事的成本降到可忽略。真正替换机制时按「可卸载契约」整体移除，不要在上面继续加策略。
- **移除全局文件的行为变化。** 依赖 `%APPDATA%\Answra\AGENTS.md` 的 CLI 用户会失去这段约定。按仓库惯例不做数据迁移、不保留读取路径；对应的重新引入条件见上文。
- 防回退：`core/instruction` 不得获得持久化、事件、IPC 或 schema；system 拼接不得重新引入文件正文；变更提示只追加到当步用户消息，不得写 transcript。
