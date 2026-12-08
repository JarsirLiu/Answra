# Note：未知工具调用不再终止 Turn

状态：已实施

## 问题

2026-12-08 的真实 CLI 会话中，模型连续发起 4 次 `Glob` 调用，随后同一轮的两条合法 `Grep`
结果被写成 `工具没有已授权的本地执行器：Glob`，最后 `turn-end failed`，整轮对话终止。

会话证据：`%APPDATA%\Answra\cli\sessions\sessions.sqlite`，conversation
`43d45def-895c-4a15-8320-26b483fda3a8`：

- seq 120–127：`Glob` 的 tool-call 与 SDK 写入的 tool-error；
  `Model tried to call unavailable tool 'Glob'. Available tools: Read, Grep, Edit, RunCommand,
  WebSearch, WebFetch, Skill.`
- seq 128–129：两条合法的 `Grep` tool-call；
- seq 130–131：两条 `Grep` 的 tool-result 变成 `工具没有已授权的本地执行器：Glob`；
- seq 132：`turn-end failed`。

排除的假设：工具描述泄漏。SDK 的可用工具列表恰好是 7 个已授权工具，说明 `Glob` 的描述没有
进入请求；模型输出了一个未下发的名字，客户端必须在边界上收口。

## 涉及范围

- `apps/agent/src/core/tool/contracts.ts`：新增 `unknown-tool` 失败码、`ModelToolCall`、
  `unknownToolFailure`
- `apps/agent/src/core/tool/executor/resolveToolCall.ts`：调用是否可执行的纯判定
- `apps/agent/src/core/agent/toolCallExecutor.ts`：批量执行遇到不可执行调用时写失败结果并继续
- `apps/agent/src/core/agent/providerStepRunner.ts`：过滤已被 SDK 写入终态的调用
- `apps/agent/src/core/tool/aliases.ts`：别名只映射到当前已授权工具
- 测试：`test/core/tool/resolveToolCall.test.ts`、`test/core/agent/toolCallExecutor.test.ts`、
  `test/core/agent/providerStepRunner.test.ts`
- 协议、持久化、desktop IPC、UI 语义：无变化；失败工具行沿用既有 `Error:` 展示

## 根因

- AI SDK 遇到未注册工具不向 runner 抛异常，而是产生 `tool-error` part，并把
  `finishReason` 保持为 `tool-calls`。
- `providerStepRunner` 把这一轮所有 `tool-call` 都交给 `executeModelToolCalls`，包括已经有
  `tool-error` 终态的调用。
- `executeModelToolCalls` 在 `tools[toolName]` 不存在时 `throw new Error(...)`。
- 异常向上冒泡，Turn 执行器把剩余未完成调用统一写成这条错误，Turn 判失败。
- 根因不是授权层失效：`ToolRegistry.authorize` 只暴露声明的 `ToolId[]`。缺的是执行层没有
  “该调用已有终态”与“未下发工具是业务失败而非基础设施错误”的契约。

## 修复

- 执行前记录 `resolvedToolCallIds`（来自 `tool-result` / `tool-error`），过滤后再交给本地执行器，
  避免重复执行、重复写结果。
- 新增 `resolveToolCall`：`tools` 缺失、名字不存在、条目没有 `execute` 都返回 `unavailable`，
  附带 `unknown-tool` 失败；只有可执行定义返回 `executable`。
- `executeModelToolCalls` 对 `unavailable` 写一条失败 `tool-execution-finished` 后 `continue`，
  不再 `throw`。真实基础设施错误仍向上抛。
- 失败文案与 Claude Code 对齐：`No such tool available: <name>`；UI 已有逻辑补 `Error: ` 前缀，
  并保留该工具行（成功绿点 / 失败红点）。
- `providerStepRunner` 在写事件前把“未下发工具”的 `tool-error` 文案归一化成同一句
  `No such tool available: <name>`。SDK 原文是 `Model tried to call unavailable tool ...`
  并附带全部可用工具，既冗长也不适合作为稳定断言；输入非法等其它 `tool-error` 不改写。

## 决定

- 未知工具不是异常，是一次有终态的业务失败；Turn 必须继续，让模型看到失败结果并自行换工具。
- 失败文案由本地归一化，UI 与模型上下文看到同一句原因；不把 SDK 的可用工具清单写进 transcript。
- 执行层只处理“有定义且没有终态”的调用；SDK 已经写入终态的调用不再执行。
- 失败行保留在 transcript，不隐藏；用户和模型都能看到模型尝试了什么、为什么失败。
- 别名修复只映射到当前请求里的工具；目标不存在返回 `null`，不伪造工具。

## 曾考虑的替代方案

- **只在 `providerStepRunner` 过滤终态调用。** 过滤必要但不充分：执行器仍有 `throw` 路径，
  一旦上游漏过滤就复发，且没有可单测的“无定义调用”语义。舍弃作为唯一方案。
- **依赖 SDK 把未知工具当成 Turn 结束。** `finishReason` 仍是 `tool-calls`，本地执行循环必须
  决定是否继续；交给 SDK 会重演本次中断。舍弃。
- **捕获所有执行异常后继续。** 会吞掉进程崩溃、磁盘失败等真实错误，丢失失败原因。只对
  “无授权定义”这一确定情形产出失败结果，其余继续抛出。
- **隐藏未知工具行，只写系统提示。** 用户无法区分“模型没调用”和“调用了不存在工具”，也不利于
  排查模型行为。舍弃。
- **新增权限确认弹窗。** 解决的是“用户是否允许”，与“错误调用是否终止 Turn”不是同一问题，
  混在一起会扩大范围。舍弃。

## 后果与防回退

- 模型可以安全地“试错”工具名：失败结果回到模型，Turn 继续，不会整轮丢失。
- `resolvedToolCallIds` 依赖流里的 `tool-result` / `tool-error` part；如果 provider 只发
  `tool-call` 不发终态，过滤不会误伤。
- 结果条目 id 固定为 `<toolCallId>:result`，SDK 的 `tool-error` 与本地失败结果第二次写入是
  no-op；回归测试必须断言“只有一条”。
- 防回退测试：
  - 未注册 + 合法混合：Turn completed、合法工具执行一次、未注册只有一条 tool-error；
  - 只有未注册：Turn completed、不调用执行器；
  - 两个场景都断言 `tool-error.errorText === "No such tool available: <name>"`；
  - `resolveToolCall` 四种输入；
  - 无定义调用不抛异常且后续调用继续；
  - 只授权 `Read` 时 `ToolSet` 不含已注册的 `Glob`。
- 不使用 `Glob` 作为未知工具样例：它已注册，会让用例失去意义。

## 验证

- `pnpm --filter @answra/agent test`：151 个文件、1187 个用例通过。
- `pnpm --filter @answra/agent typecheck`：通过。
- 新增用例：`resolveToolCall.test.ts`、`toolCallExecutor.test.ts`、
  `providerStepRunner.test.ts` 的两个未知工具场景、`toolSet.test.ts` 的授权隔离。
- 真实复现条件：让模型输出任意未下发工具名，观察 transcript 只有一条失败结果且 Turn completed。
