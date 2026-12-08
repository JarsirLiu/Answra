# Note：工具授权与执行分层收口

状态：已实施

## 问题

2026-12-08 的真实会话里，模型连续发起 4 次 `Glob` 调用。SDK 对每次未知工具都写了
`tool-error`：`Model tried to call unavailable tool 'Glob'. Available tools: Read, Grep, Edit,
RunCommand, WebSearch, WebFetch, Skill.`，同轮后续两条合法 `Grep` 的结果却被写成
`工具没有已授权的本地执行器：Glob`，最后 `turn-end failed`，整轮终止。会话证据位于
`%APPDATA%\Answra\cli\sessions\sessions.sqlite`，conversation
`43d45def-895c-4a15-8320-26b483fda3a8` 的 seq 120–132。

排除的假设：这不是权限泄漏。`ToolRegistry.authorize` 只按 `ToolId[]` 生成 `ToolSet`，
SDK 报错里的 available tools 恰好是 7 个授权工具，说明未授权工具的描述没有进入请求。
模型输出一个没给它的名字，是生成端行为，客户端必须在边界上收口。

真正的问题是执行层缺少“这个调用已经有终态”的概念，并且用异常表达一个已知的业务结果：

- `apps/agent/src/core/tool/executor/executeToolCall.ts` 只负责单次调用的校验、超时、预算和投影，是纯的；
- `apps/agent/src/core/agent/toolCallExecutor.ts` 批量执行同一批调用，遇到 `tools[toolName]` 不存在时
  `throw new Error`；
- AI SDK 遇到未知工具不向 runner 抛错，而是产生 `tool-error` part 并把 `finishReason` 保持为
  `tool-calls`；
- 执行器随后把同一批调用再执行一遍，异常向上冒泡，恢复流程把剩余未完成调用统一写成这条
  `Glob` 错误，Turn 被判失败。

同一结构性问题还表现为三处事实并行：

- 工具名事实在 `core/tool/names.ts`、`core/tool/ids.ts`、`core/model/toolCallRepair.ts` 三张表里各写一份；
- `ToolRegistry` 同时承担注册表、授权和 AI SDK 适配；
- `ToolFailureCode` 没有 `unknown-tool`，执行层无法用类型表达“模型叫了一个未下发的工具”。

## 涉及范围

- 工具契约与注册：`apps/agent/src/core/tool/contracts.ts`、`registry.ts`、`names.ts`、`ids.ts`、`index.ts`
- 单次执行与结果：`apps/agent/src/core/tool/executor/`
- 模型工具名修复：`apps/agent/src/core/model/toolCallRepair.ts`、`modelTransport.ts`
- Step 编排与批量执行：`apps/agent/src/core/agent/providerStepRunner.ts`、`toolCallExecutor.ts`
- 授权声明：`apps/agent/src/bots/coding/policy.ts`、`apps/agent/src/bots/general/profile.ts`、`apps/agent/src/interview/agentFactory.ts`
- 测试：`apps/agent/test/core/tool/`、`apps/agent/test/core/agent/`、`apps/agent/test/core/model/`、`apps/agent/test/coding/agent.test.ts`
- 协议、持久化、desktop IPC、UI 展示语义：无变化
- 相关 Note：
  - `docs/notes/implemented/architecture/2026-11-16-tool-runtime-directory-decomposition.md`
  - `docs/notes/proposed/architecture/2026-11-16-tool-runtime-portability-and-directory-contract.md`
  - `docs/notes/implemented/bug-fix/2026-12-08-tui-tool-row-claude-code-alignment.md`

## 决定

### 1. 目标分层

每层只做一件事，错误调用在任何一层都不会升级为 Turn 失败。

| 层 | 位置 | 唯一职责 | 禁止 |
| --- | --- | --- | --- |
| L1 授权 | `core/tool/toolSet.ts` + Bot policy/profile | 按 `ToolId[]` 投影 `ToolSet`；未授权工具不进请求 | 不做执行、不改名字 |
| L2 名字解析 | `core/tool/aliases.ts` | 别名只映射到当前 `ToolSet` 里存在的名字 | 不伪造工具、不感知模型 |
| L3 生成边界 | AI SDK（既有） | 未知名/非法参数产出 `tool-error` | 不改 `finishReason` |
| L4 执行闸门 | `core/tool/executor/resolveToolCall.ts` + `core/agent/toolCallExecutor.ts` | 只执行有定义且无终态的调用；其余写失败结果并继续 | 不用异常终止 Turn、不重复写结果 |
| L5 回归测试 | `test/core/tool/`、`test/core/agent/` | 锁住接缝行为 | 只测单层内部、不测跨层组合 |

`core/tool` 仍然不写工具事件、不 import `core/session`、`core/agent` 或任何领域目录，符合
`AGENTS.md` 的既有约束；事件写入保留在 `core/agent`。本方案只把“这个调用该不该执行、失败是什么”
变成 tool 层的纯函数。

### 2. 目标结构

```text
apps/agent/src/core/tool/
  contracts.ts            + ToolFailureCode "unknown-tool"、ModelToolCall、unknownToolFailure、
                            ToolSessionContext、ToolAuthorization
  registry.ts             只留注册表；authorize 委托 toolSet
  toolSet.ts              createAuthorizedToolSet（授权投影 + AI SDK 适配）
  aliases.ts              工具名别名唯一事实 + createToolCallRepair
  executor/
    executeToolCall.ts    （不变）
    resolveToolCall.ts    tools + call -> executable | unavailable(失败原因)
    result.ts / resultBudget.ts / timeout.ts（不变）
  builtin/                （不变）
  mcp/                    （不变）
```

### 3. 实施记录

按以下顺序落地；每一步都能独立编译、独立测试、独立回滚，不在一步里同时改行为和目录。

#### Step 1 契约补齐（不改变行为）

- `contracts.ts`：`ToolFailureCode` 增加 `"unknown-tool"`；把 `ModelToolCall` 从
  `core/agent/toolCallExecutor.ts` 移入 tool 契约，并把 `ToolSessionContext` / `ToolAuthorization`
  从 `registry.ts` 一并归位；新增 `unknownToolFailure(toolName)`，返回
  `{ code: "unknown-tool", message: "No such tool available: <name>" }`。
- `index.ts` 导出新增类型；`toolCallExecutor.ts` 改为从 tool 层 import 类型，行为不变。
- 完成标志：`@answra/agent` typecheck 通过，现有 agent 测试无行为变化。

#### Step 2 纯解析器（新增，不接线）

- 新增 `executor/resolveToolCall.ts`：
  - `tools === undefined`、名字不存在、条目没有 `execute` → `unavailable` + `unknownToolFailure`；
  - 否则 → `executable`，返回该条目的 `execute`。
- 测试：`test/core/tool/resolveToolCall.test.ts` 覆盖四种输入。
- 完成标志：新文件单测通过；生产代码尚未调用它。

#### Step 3 执行器兜底（修 Turn 中断）

- `core/agent/toolCallExecutor.ts`：用 `resolveToolCall` 判定；`unavailable` 时写一条
  `tool-execution-finished`（`success: false`，`errorText` 取失败消息）后 `continue`，删除 `throw`。
- `providerStepRunner.ts` 记录 `tool-result` / `tool-error` 的 `toolCallId`（`resolvedToolCallIds`），
  执行前过滤，避免重复执行；不改变 `finishReason` 判定。
- `providerStepRunner.ts` 在写事件前把未下发工具的 `tool-error` 文案归一化成
  `No such tool available: <name>`，SDK 原文（附带全部可用工具）不进入 transcript。
- 事件写入仍在 agent 层；tool 层只返回判定结果。
- 测试：
  - 新增 `test/core/agent/toolCallExecutor.test.ts`：无定义调用不抛异常、只写一条失败结果、后续合法调用继续执行、abort 时停止；
  - `providerStepRunner.test.ts` 增加“未注册名（如 `NotARealTool`）+ 合法 `lookup` 混合”：Turn completed、`lookup` 执行一次、未注册调用只有一条失败结果、无重复结果；
  - 增加“只有未注册工具”：Turn completed，模型能看到失败结果；
  - 两个场景都断言归一化后的 `errorText`。
  - 不复用 `Glob` 作为未知工具样例：Glob 已注册，用它会让用例失去意义。
- 完成标志：上述用例通过；`apps/agent/test/coding/agent.test.ts` 的旧工具表期望加 `Glob`。

#### Step 4 注册表拆分与别名归位（纯结构）

- 新增 `toolSet.ts`：`createAuthorizedToolSet({ entries, authorization, context })` 与
  `createModelTool`；`registry.authorize` 保留为薄委托，调用方不变。
- 新增 `aliases.ts`：把 `core/model/toolCallRepair.ts` 的别名表与解析逻辑搬过来；删除原文件与其测试，
  测试迁移到 `test/core/tool/toolCallAliases.test.ts`。
- `providerStepRunner` 在发起请求时注入由 `modelRequest.tools` 构造的
  `experimental_repairToolCall`；`core/model` 不再持有工具名事实（`modelTransport` 无需新增入参）。
- 测试：`test/core/tool/toolSet.test.ts` 断言“只授权 Read 时，即使 Glob 已注册，`ToolSet` 只有 Read”；
  `toolCallAliases.test.ts` 断言别名只命中已授权名字、目标不存在返回 `null`。
- 完成标志：`core/model` 不再持有工具名事实；授权、别名、注册三类测试各自独立。

#### Step 5 文档与门禁

- 本 Note 迁入 `implemented/architecture/`，补“后果与防回退”“验证”。
- 单独新增 bug-fix Note，记录会话库证据、五层职责和“SDK tool-error 不得再被执行”的结论。
- 实际运行：`pnpm --filter @answra/agent test`、`pnpm --filter @answra/agent typecheck`、
  `pnpm notes:check`、`pnpm db:check`、`pnpm architecture:check`、`pnpm tokens:check`。
- 全量 `pnpm verify` 在本次改动时被工作区里并行的 provider/model 重构挡住（`packages/shared` 与
  `packages/ui` 的格式/改名未完成），不属于本方案范围；恢复后需要补跑。

### 4. 明确不做

- 不把批量执行整体搬进 `core/tool`：那会让 tool 层依赖 session 事件，违反 `AGENTS.md`。
- 不新增权限确认弹窗或审批流：本次是执行语义问题，不是交互问题。
- 不捕获并吞掉所有异常：只把“无授权定义”这一确定情形转成失败结果，真实基础设施错误继续向上抛。
- 不改模型可见工具名，不为每个别名暴露一个工具。
- 不在本次处理 `builtin/web/tool.ts` 对 `core/context/budget` 的常量依赖：它读取的是静态产品预算，
  不是会话状态；改成注入会把同一事实拆成两处，风险大于收益。

## 模块边界

| 模块 | 可依赖 | 不可依赖 |
| --- | --- | --- |
| `core/tool` | `@answra/shared/schema`、`ai`、Node 内置、本目录 | `core/session`、`core/agent`、`core/transcript`、任何 `bots/*` 或领域目录 |
| `core/agent` | `core/tool` 的公开入口、`core/session` | 不复制工具名表、不复制失败码 |
| `core/model` | `ai`、provider SDK | 不持有工具名、授权或别名事实 |
| `bots/*` / 领域 | `core/tool` 的公开入口 | 不直接 import 工具实现、不构造 `ToolSet` |

`core/tool` 对外只经 `core/tool/index.ts` 暴露：契约、`ToolRegistry`、`createAuthorizedToolSet`、
`resolveToolCall`、`createToolCallRepair`、内置工具装配。领域工具继续留在
`src/browser/tools/`、`src/interview/tools/`，只依赖契约。

## 曾考虑的替代方案

- **只在 `providerStepRunner` 过滤终态调用。** 过滤是必要的，但不够：执行器仍有 `throw` 路径，
  一旦上游漏过滤就复发，而且没有可单测的“无定义调用”语义。因此只作为第一道闸，不作为唯一方案。
- **完全依赖 SDK 的 `tool-error`。** SDK 已经产出错误结果，但 `finishReason` 仍是 `tool-calls`，
  本地执行循环必须知道“这个调用已终态”；否则会重复执行并中断整轮。舍弃。
- **把批量执行搬进 `core/tool`。** 能让目录看起来更聚合，但会违反 `AGENTS.md` 的“不写工具事件”，
  并把 tool 层绑定到 session 契约。舍弃，改用纯解析器 + agent 写事件。
- **新增权限确认弹窗或审批。** 解决的是“用户是否允许”，本次问题是“错误调用是否终止 Turn”。
  两者不能互相替代，混在一起会让范围失控。舍弃。
- **捕获所有执行异常后继续。** 会吞掉真实的基础设施错误（进程崩溃、磁盘失败），丢失失败原因。
  只对“无授权定义”这一确定情形产出失败结果，其余继续抛出。
- **让模型自然语言提示“工具不可用”。** 模型需要的是结构化的失败结果；系统提示无法保证下一次
  调用合法，也无法让 UI 展示。舍弃。

## 后果与防回退

- 授权、执行判定、事件写入各有唯一所有者：`toolSet.ts` 只选择，`resolveToolCall.ts` 只判定，
  `core/agent` 只写事件；tool 层不再出现 `throw` 终止 Turn 的路径。
- `core/model` 不再持有工具名事实；别名表与 `names.ts`、`ids.ts` 同属 tool 层，减少三处漂移。
- `ToolRegistry` 只剩注册表，授权与 SDK 适配的测试可以独立于 Map 生命周期。
- 防回退测试：
  - `toolSet.test.ts`：只授权 `Read` 时，即使 `Glob` 已注册，`ToolSet` 也不包含 `Glob`；
  - `toolCallAliases.test.ts`：别名只命中已授权名字，目标不存在返回 `null`；
  - `resolveToolCall.test.ts`：四种输入都返回确定状态，不抛异常；
  - `toolCallExecutor.test.ts`：无定义调用写失败结果并继续，只有 abort 才停止；
  - `modelToolSet.test.ts`：模型声明必须剥离 `execute`、保留描述与 schema，且不改动原集合；
  - `providerStepRunner.test.ts`：未注册 + 合法混合、只有未注册两种场景都不失败 Turn。

## 验证

- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/agent test`：151 个文件、1187 个用例通过。
- 新增与迁移用例：`resolveToolCall.test.ts`、`toolSet.test.ts`、`toolCallAliases.test.ts`、
  `toolCallExecutor.test.ts`、`modelToolSet.test.ts`（剥离 `execute`、保留声明、不改动原集合），
  以及 `providerStepRunner.test.ts` 的两个未知工具场景。
- 可观察结果：模型发出未授权工具名时 Turn 正常结束，后续合法调用照常执行；transcript 中该调用
  只有一条失败结果。
- 需要的实机验证：用真实 provider 复现一次模型输出未下发工具名的会话，确认不再出现
  `turn-end failed`。

## 风险

- `resolvedToolCallIds` 依赖流里的 `tool-result` / `tool-error` part。如果某个 provider 只发
  `tool-call` 不发终态，过滤不会误伤；但如果 provider-executed 工具与本地工具共用 id，需要用例锁住。
- `MockLanguageModelV3` 与真实 provider 的 part 顺序可能不同。Step 3 的用例必须经 `streamText`
  真实解析路径，而不是直接调用执行器。
- 失败结果的条目 id 与 SDK 的 `tool-error` 都落到 `<toolCallId>:result`，第二次写入是 no-op；
  这是既有契约，需要在测试里明确断言“只有一条”。
- 拆 `registry` 和搬别名是纯结构改动，若与行为修复同一提交会放大回滚范围；因此拆成独立 Step。
- Step 4 删除 `core/model/toolCallRepair.ts` 需要同步迁移到 `core/tool/aliases.ts`；遗漏会让
  typecheck 或测试引用失效。

## 已知裂缝（留待工具系统优化，不在结构整理范围）

以下问题都会改变模型可见输入或跨包契约，不能用纯结构整理解决，先记录事实：

- **工具结果有两套投影，模型路径没有走 `formatModelContent`。** `executeToolCall` 把格式化文本
  做字节/预算检查后写入 `modelContent`，但 `toolSet.ts` 对 `exposeOutput` 工具把原始结构化 output
  写进事件，`core/transcript/projection.ts` 再用 `JSON.stringify(part.output)` 生成模型消息。
  结果是 Read 的行号、Grep 的命中排版不进入模型上下文，`resultBudget` 也只约束了模型看不到的那份。
  修复需要让事件同时携带「UI output」与「模型文本」，属于事件契约变更。
- **执行判定的 `unavailable` 混合了两种语义。** `resolveToolCall` 把“名字不存在”和“定义没有
  `execute`”都归为 `unknown-tool`；`modelToolSet` 靠运行时剥离 `execute` 区分模型声明与本地执行器，
  类型系统不阻止把已剥离的集合传给执行器。严格做法是分离 `ModelToolDeclarations` 与
  `ExecutableToolSet`，并让“缺执行器”作为编程错误 fail loud。
- **执行结果靠结构判别。** `isModelToolExecution` 会把形如 `{ success, modelContent }` 的工具原始
  输出误当成执行信封；未知形状又被兜底为“成功 + 空 modelContent”。应改为执行器内部归一化。
- **工具名作对象键的边界未硬化。** `createAuthorizedToolSet`/`modelToolSet` 使用普通对象；`__proto__`
  能通过 `MODEL_TOOL_NAME_PATTERN` 且会被 `Object.entries` 静默丢掉，`constructor` 会误报“工具名重复”。
  工具名由开发者静态给出，真实影响低，但应改用 `Map` 或 `Object.create(null)` 并补一条名字边界用例。
