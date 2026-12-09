# Note：Coding Agent 取消工具步数硬上限

状态：已实施

## 问题

CLI coding 在单个 Turn 的第 20 个工具步后收到 `MAX_STEPS_PROMPT`，模型被迫停止调用工具并输出「我这一轮工具步数用完了，提交命令需要你来跑」。一个需要读取、修改、验证多轮的长任务，会在真正完成前被截断，只能由用户重新发起下一轮；用户无法在同一个 Turn 内让 Agent 继续。

这条额度原本属于 Conversation 的短任务保护，Coding Agent 在复用 `createToolStepLimit()` 时把它一起继承了下来。对编码任务而言，20 步不是安全边界，而是正常工作的中断点。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/bots/coding/agent.ts`：Coding Agent 不再安装 `createToolStepLimit()`，`AgentModelRequest` 只携带 tools。
  - `apps/agent/src/core/agent/toolStepLimit.ts`：保留给 Conversation 与面试演练，不改其 20 步语义。
- 测试：`apps/agent/test/coding/agent.test.ts` 增加「编码 Agent 不声明 `prepareStep`」断言；`apps/agent/test/core/agent/toolStepLimit.test.ts` 继续锁定对话/面试的额度行为。
- 表面：影响 CLI 与桌面共用的 Coding Agent 的 Turn 时长；不改 Agent 事件、`SessionFrame`、远程协议、SQLite schema、TUI 或 IPC。
- 相关 Note：[Conversation 工具步数上限与 tool-calls 终态](./2026-11-10-conversation-step-limit-and-terminal.md)、[Turn steer 与队列收件箱](../architecture/2026-12-03-turn-steer-and-queue-inbox.md)、[单次工具输出的统一字节预算](../architecture/2026-12-08-tool-output-budget.md)。

## 根因

`SessionTurnExecutor` 的 step 循环本身没有上限（见 Turn steer Note 第 9 节），额度由领域 Agent 在 `prepareStep` 里自行声明。Coding Agent 直接复用了为 Conversation 设计的工厂：

```ts
...(toolSet ? { tools: toolSet, ...createToolStepLimit() } : {})
```

`createToolStepLimit()` 在第 20 步返回 `toolChoice: "none"` 并追加总结提示。它对「短对话不要无限循环」是合理的，对「读代码 → 改多文件 → 跑测试 → 修失败」的长任务则不成立。

## 决定

### 1. Coding Agent 不声明工具步额度

Coding Agent 的 `prepare()` 只返回 tools，不返回 `prepareStep`。因此 Claude 风格的多步工具循环在 Coding Agent 内没有步数上限，直到：

- 模型自己给出最终文本（正常完成）；
- 用户取消或中断（`aborted`）；
- 上下文预算无法再收敛（`context-exhausted`）；
- provider 或工具自身失败。

这三类终止都不依赖「第 N 步」这个数字。

### 2. Conversation 与面试演练保持 20 步

`createToolStepLimit()` 的现有语义不变，仍供 `bots/general/agent.ts` 与 `interview/agentFactory.ts` 使用。它们的任务形态是短对话或单次回复，20 步足够覆盖正常工具使用，也能防止模型在原地打转时无限消耗。

### 3. 兜底不靠步数

取消编码步数上限后，长任务的资源边界由现有机制承担：

- 单次工具结果仍有 `TOOL_OUTPUT_MAX_BYTES = 16 KiB` 的模型可见上限；
- 每个 Step 发送前都经过 `StepContextManager.prepare()` 的裁剪/压缩与 `RequestGate` 的 `inputLimit` 断言；
- 工具自身有超时，用户可随时取消。

这些机制限制的是「一次请求能带多少上下文」和「单条结果多大」，不是「一个 Turn 能走多少步」。

## 修复

- 删除 `apps/agent/src/bots/coding/agent.ts` 对 `createToolStepLimit` 的 import 与展开。
- 保留 `toolStepLimit.ts`，不改变 Conversation/面试的行为。
- 在 Coding Agent 测试中断言 `modelRequest.prepareStep` 不存在，防止后续重构把额度重新装回来。

## 曾考虑的替代方案

- **把 20 提高到 100 或 1000：** 舍弃。仍然是硬悬崖，只是把中断点后移；任务再长一点会以同样方式失败，还会让「上限是多少」变成新的隐性契约。
- **达到上限后自动开新 Turn 继续：** 舍弃。长任务被切成多个 Turn，transcript 里会出现模型看不到的边界，排队/取消/恢复语义也随之复杂化；本次不需要改变 Turn 模型。
- **改成按 profile 或环境变量可配置：** 舍弃。当前只有「长任务不应被步数截断」这一条真实需求，增加配置面和默认值争议没有收益；真要重新引入上限时，应作为独立的策略设计。
- **所有 Agent 一起去掉上限：** 舍弃。Conversation 与面试的短任务仍需要收敛保护，且现有浏览器工具 Note 明确以 20 步作为失控兜底；本次只改编码领域。
- **只改 CLI 侧、桌面 coding 保留上限：** 舍弃。CLI 与桌面共用同一个 `bots/coding/agent.ts`，强行分叉会让同一编码任务在两个宿主行为不同。

## 后果与防回退

- Coding Agent 的 Turn 可以持续任意多个工具步；模型若陷入循环，只能靠用户取消或上下文上限终止。这是为长任务完成能力有意接受的代价。
- 不得把 `createToolStepLimit()` 重新加回 Coding Agent；若未来需要防止失控，应新增独立的循环检测或可观测的软提醒，而不是恢复硬步数截断。
- Conversation 与面试演练的 20 步额度不属于本次变更范围；不要因为 Coding Agent 取消上限而顺手删除共享工厂。
- 工具输出预算的 20 步聚合计算不再覆盖 Coding Agent；Coding 的上下文上界由每个 Step 的压缩与 `inputLimit` 保证，单条结果仍受 16 KiB 约束。

## 验证

- `apps/agent/test/coding/agent.test.ts`：Coding Agent 的 `prepare()` 返回完整 tools，且 `prepareStep` 为 `undefined`。
- `apps/agent/test/core/agent/toolStepLimit.test.ts`：第 20 步仍返回 `toolChoice: "none"` 与总结提示，证明 Conversation/面试额度未变。
- `apps/agent/test/core/agent/providerStepRunner.test.ts`：显式声明 `prepareStep` 时仍会被应用到请求；Coding 只是不声明。
- 命令：`pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/agent test`、`pnpm notes:check`。
- 实机：CLI coding 发起需要超过 20 个工具步的任务（多文件读取、修改、测试、修复），确认不再出现「工具调用步数已达到上限」的强制总结，直到模型自然完成或用户取消。
