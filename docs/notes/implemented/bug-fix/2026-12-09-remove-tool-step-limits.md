# Note：移除所有模式的工具步数上限

状态：已实施

## 问题

所有使用工具的 Agent 都在第 20 个工具步被强制收尾。CLI coding 的表现最直接：模型输出「我这一轮工具步数用完了，提交命令需要你来跑」，一个需要读取、修改、验证多轮的长任务在真正完成前被截断，只能由用户重新发起下一轮。

这条额度由 `createToolStepLimit()` 提供：`prepareStep` 在 `stepNumber >= 20` 时把 `toolChoice` 设为 `"none"` 并追加 `MAX_STEPS_PROMPT`。它原本是为 Conversation 的短任务设计的，后来被 Coding 与面试演练一并复用。对长任务而言，20 不是安全边界，而是正常工作被中断的位置。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/agent/toolStepLimit.ts` 与 `apps/agent/test/core/agent/toolStepLimit.test.ts`：删除。
  - `apps/agent/src/core/agent/definition.ts`：`AgentModelRequest` 删除 `prepareStep`。
  - `apps/agent/src/core/agent/providerStepRunner.ts`：删除项目级 `prepareForStep`；仍显式给 SDK 传 `prepareStep: undefined`，保证一次 stream 只发一次模型请求。
  - `apps/agent/src/core/session/contracts.ts`：`StepStart` 删除 `toolStepIndex`。
  - `apps/agent/src/core/session/turnExecutor.ts`：删除 `toolStepIndex` 的累计与 steer 重置；Turn 级 `index` 保留。
  - `apps/agent/src/bots/general/agent.ts`、`apps/agent/src/bots/coding/agent.ts`、`apps/agent/src/interview/agentFactory.ts`：不再安装任何工具步额度。
- 测试：删除 `toolStepLimit.test.ts`；`providerStepRunner.test.ts` 删除额度注入用例与 `toolStepIndex`；`turnExecutor.test.ts` 改为只断言 Turn 级 `index` 跨 step 递增；各 `stepStart` fixture 删除 `toolStepIndex`。
- 表面：只影响 Agent 内部的模型请求循环；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema、TUI、桌面 IPC，也不新增用户配置。
- 相关 Note：[Conversation 工具步数上限与 tool-calls 终态](./2026-11-10-conversation-step-limit-and-terminal.md)（步数额度部分已被本 Note 取代）、[Turn steer 与队列收件箱](../architecture/2026-12-03-turn-steer-and-queue-inbox.md)、[单次工具输出的统一字节预算](../architecture/2026-12-08-tool-output-budget.md)。

## 根因

`SessionTurnExecutor` 的 step 循环本身没有上限（见 Turn steer Note 第 9 节），额度由领域 Agent 在 `prepareStep` 里自行声明。Coding Agent 与面试 Agent 直接复用了为 Conversation 设计的工厂：

```ts
...(toolSet ? { tools: toolSet, ...createToolStepLimit() } : {})
```

只要领域装了它，模型在第 20 步后就被禁止再调用工具，只能输出总结。三个领域都装，等于所有带工具的模式都有同一道硬悬崖。

## 决定

### 1. 所有模式都不设工具步数上限

删除 `createToolStepLimit()` 及其 `prepareStep` 接线后，Conversation、Coding、Interview（演练 / 辅助 / 资料整理）都没有工具步数上限。一个 Turn 只会因为以下原因结束：

- 模型给出非 `tool-calls` 的最终响应（正常完成）；
- 用户取消或中断（`aborted`）；
- 上下文无法再压缩到 `inputLimit` 以内（`context-exhausted`）；
- provider、工具或存储失败。

不再有「第 N 步」这个终止条件。

### 2. 整条额度机制一起删除，不留死代码

不只删三个 Agent 的调用，还删除：

- `toolStepLimit.ts` 与 `MAX_TOOL_STEPS` / `MAX_STEPS_PROMPT`；
- `AgentModelRequest.prepareStep` 项目级 hook；
- `StepStart.toolStepIndex` 以及 TurnExecutor 的累计 / steer 重置。

保留一个没有消费者的 `prepareStep` 或 `toolStepIndex`，会让下一个人误以为额度仍然存在，或重新把它接回来。

`ProviderStepRunner` 仍向 AI SDK 传 `prepareStep: undefined`：这不属于额度，作用是让 SDK 不接管 step 循环；工具执行与后续 Step 始终由项目 `SessionTurnExecutor` 编排。

### 3. 自动压缩覆盖所有会话模式

取消步数上限后，长任务能不能持续，取决于每步发送前的上下文收敛。现状如下：

| 模式 | 自动压缩 | 装配位置与说明 |
| --- | --- | --- |
| Conversation | 是 | `assembleSession` 构造 `ContextCompactor`，`PreparationStepContextManager` 在每个 Step 请求前调用 `ContextPreparation` |
| Coding | 是 | 同上；CLI 与桌面 coding 共用 |
| Interview 演练 / 辅助 / 资料整理 | 是 | 同上；三个模式各自持有 `SessionRuntime`，但装配逻辑相同 |
| Answer（截图答题） | 否 | 不走 `assembleSession`，没有 transcript 历史与工具，只有当前一次输入；由 `RequestBudgetGate` 在发送前断言 `inputLimit` |

Answer 不做压缩是有意的：它没有可压缩的历史，压缩只会把当前题目或截图摘要掉。它的长任务风险不存在，也没有工具步循环。

### 4. 资源边界不靠步数

- 单次工具结果仍有 `TOOL_OUTPUT_MAX_BYTES = 16 KiB` 的模型可见上限；
- 每个 Step 发送前都经过 `ContextPreparation` 的裁剪 / 压缩，以及 `RequestGate` 的 `inputLimit` 断言；
- 工具自身有超时，用户可随时取消。

这些机制限制「一次请求能带多少上下文」和「单条结果多大」，不限制「一个 Turn 能走多少步」。

## 修复

- 删除 `toolStepLimit.ts` 与对应测试。
- `AgentModelRequest` 删除 `prepareStep`；`ProviderStepRunner` 删除 `prepareForStep`。
- `StepStart` 删除 `toolStepIndex`；`SessionTurnExecutor` 删除累计与 steer 重置，只保留 Turn 级 `index` 与 assistant 消息轮换。
- Conversation、Coding、Interview 三个 Agent 定义删除额度安装。
- 测试 fixture 与 `providerStepRunner` / `turnExecutor` 用例同步收敛；Turn steer 仍保留「投递后 assistant 消息轮换」的测试。

## 曾考虑的替代方案

- **把 20 提高到 100 或 1000：** 舍弃。仍然是硬悬崖，只是把中断点后移；任务再长一点会以同样方式失败。
- **达到上限后自动开新 Turn 继续：** 舍弃。长任务被切成多个 Turn，transcript 里会出现模型看不到的边界，排队 / 取消 / 恢复语义也随之复杂化。
- **只保留 Conversation/Interview 的额度，Coding 不设：** 舍弃。用户要求所有模式都不加步数限制；而且短任务同样可能是多轮工具任务（例如浏览器观察周期）。真正需要防失控时应做循环检测或可观测软提醒，而不是恢复硬步数截断。
- **保留 `prepareStep` hook，只移除三个 Agent 的调用：** 舍弃。没有消费者的 hook 会成为下一次误接回的入口，也让 `toolStepIndex` 变成无法解释的死字段。
- **改成按 profile 或环境变量可配置：** 舍弃。当前没有「需要上限」的真实需求，增加配置面和默认值争议没有收益。

## 后果与防回退

- 所有带工具的 Turn 都可以持续任意多个工具步；模型若陷入循环，只能靠用户取消、上下文上限或工具失败终止。这是为长任务完成能力有意接受的代价。
- 不得重新引入 `MAX_TOOL_STEPS`、`MAX_STEPS_PROMPT`、`createToolStepLimit`、`AgentModelRequest.prepareStep` 或 `StepStart.toolStepIndex`。将来若需要防止失控，应新增独立的循环检测或可观测的软提醒，并单独写 Note。
- Conversation / Coding / Interview 的自动压缩装配不能拆：`assembleSession` 必须继续构造 `ContextCompactor` 与 `PreparationStepContextManager`，否则取消步数上限后长任务会直接撞上下文上限。
- Answer 仍是一次性请求；不要为了「统一」给它接 `assembleSession` 或压缩，它没有历史可压缩。

## 验证

- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/agent test`：通过，包含删除额度测试后的全量用例。
- `turnExecutor.test.ts`：Turn 级 `index` 跨工具步递增；steer 投递后 `index` 继续递增，不重新计数，assistant 消息仍会轮换。
- `providerStepRunner.test.ts`：单次 stream 只发一次模型请求；发送选项固定 `prepareStep: undefined`。
- `pnpm notes:check`：通过。
- 实机：CLI coding 发起需要超过 20 个工具步的任务（多文件读取、修改、测试、修复），确认不再出现「工具调用步数已达到上限」；同时观察 context 用量触发自动压缩后仍能继续。
