# Note：模型调用 usage 的事实来源与模块边界

状态：已实施

## 问题

改动前，一条 provider usage 被写成四份数据，且由上下文模块拥有：

1. `apps/agent/src/core/agent/providerStepRunner.ts` 从 AI SDK 的 `onStepFinish` 取裸 `inputTokens`，直接交给 `ContextPreparation.recordRequestUsage`。
2. `apps/agent/src/core/context/usageState.ts` 把它写成 `ContextUsage.usedTokens`（`source: "provider"`），同时携带 `contextWindow`、`inputLimit`、`compactAt`、`pruneAt`、`pruneTarget` 等预算字段。
3. 同一个文件把 step 实报写成 `usageAnchor`，用于“实报 + 增量”的压缩判定。
4. `apps/agent/src/core/context/compaction/compactor.ts` 再把 `estimatedTokens`、`measuredTokens`、`triggerTokens` 写进压缩状态。

后果：

- **职责错位。** usage 是模型调用的返回事实，却由 `core/context` 收集和归一化；上下文预算、压缩与模型事实互相 import。
- **两套归一化。** `streamEvents.ts` 为事件 payload 手写了一份 usage 映射，`providerStepRunner.ts` 又只取裸 `inputTokens`，缓存与推理明细在判定链路上丢失。
- **展示 DTO 反哺判定。** `ContextUsage.usedTokens` 既是状态行数据，又被 `prepare` 当作实报下界；长 Turn 内两套数字口径不一致时无法解释。
- **预算字段污染 usage。** `inputLimit`、`compactAt`、`pruneAt`、`pruneTarget` 由 `ContextBudgetPolicy` 派生，却每次 `prepare` 重写进状态，且没有任何 UI 消费。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/model/usage.ts`（新增）：AI SDK usage → 领域 `ModelUsage` 的唯一归一化入口。
  - `apps/agent/src/core/model/streamEvents.ts`：事件 payload 复用同一次归一化。
  - `apps/agent/src/core/agent/providerStepRunner.ts`：每请求结束时把 `ModelUsage` 与 `contextInputTokens` 交给宿主。
  - `apps/agent/src/conversation/application.ts`、`apps/agent/src/coding/application.ts`、`apps/agent/src/interview/application.ts`：只把上下文输入数字转给 `core/context`。
  - `apps/agent/src/core/context/preparation.ts`：压缩判定只读 usage 锚点。
  - `apps/agent/src/core/context/usageState.ts`：展示用量只接收数字，不 import 模型事实类型。
  - `packages/shared/src/schema/status.ts`：`ContextUsage` 收缩为展示 DTO。
  - `apps/agent/src/core/transcript/persistence/sessionRecord.ts`：旧记录读取时丢弃已移除的预算字段。
- UI/进程/协议/持久化表面：
  - CLI 状态行与 `/status` 继续使用 `usedTokens / contextWindow`，字段形状不变。
  - Agent 事件与 session item 的 `AgentUsage` 字段不变。
  - `state_json` 中旧 `usage` 多余字段按读入兼容处理，写回只保留新形状。
- 相关 Note：
  - [91k 上下文压缩误触发](../bug-fix/2026-12-03-context-compaction-false-trigger-at-91k.md)
  - [256k 上下文预算与旧工具结果清理](2026-11-13-context-budget-and-tool-result-clearing.md)
  - [CLI 上下文用量分母改为模型上下文窗口](../feature/2026-11-20-cli-context-usage-window-denominator.md)

## 决定

### 1. 模型调用事实归 `core/model`

新增 `apps/agent/src/core/model/usage.ts`，只做 AI SDK usage 的归一化：

```ts
interface ModelUsage {
  input?: { total: number; noCache?: number; cacheRead?: number; cacheWrite?: number };
  output?: { total: number; text?: number; reasoning?: number };
  total?: number;
}

normalizeModelUsage(usage): ModelUsage | undefined
contextInputTokens(usage): number | undefined
toAgentUsage(usage): AgentUsage
```

口径固定为：

- `input.total` 取 AI SDK `inputTokens`，**已包含** `cacheRead` / `cacheWrite`；明细只用于展示和校验，不能再加一次。
- `output.total` 取 AI SDK `outputTokens`，**已包含** `reasoning`；`text` / `reasoning` 只是明细。
- `contextInputTokens = input.total`，是当前请求的上下文占用，不含输出。
- 明细缺失时省略字段，不写 0；`totalTokens` 缺失时由 `input + output` 计算。
- AI SDK 未报告任何输入/输出时返回 `undefined`，不伪造 usage。

该文件是纯函数，不 import store、budget、compaction、transcript 或宿主。

### 2. `core/agent` 只负责挂事实

`providerStepRunner` 的 `onStepFinish` 调用 `normalizeModelUsage`，把结果同时用于：

- `StepRunnerResult.usage` / 事件 payload（经 `toAgentUsage`）；
- `onRequestFinished({ sessionId, usage, contextInputTokens })`。

`step-finished` 与 `finish` 事件的 usage 由同一个归一化函数生成，不再有两份手写映射。

### 3. `core/context` 只接收数字

- `ContextPreparation.recordRequestUsage(conversationId, contextInputTokens: number)` 只接收已归一化的输入量，不 import `ModelUsage`。
- `ContextUsage` 收缩为展示 DTO：`{ contextWindow, usedTokens, source, updatedAt }`。
  - 删除 `inputLimit`、`compactAt`、`pruneAt`、`pruneTarget`：它们由 `ContextBudgetPolicy` 派生，没有 UI 消费。
  - 保留 `contextWindow`：状态行与 `/status` 需要分母，属于展示事实。
  - 保留 `source: "estimate"`：首个请求前没有 provider 实报，用它承载展示占位；UI 继续过滤。
- **压缩判定只读 `usageAnchor`。** `finalRequestTokens = max(估算, 锚点实报 - 本轮 savedTokens)`；`ContextUsage.usedTokens` 不再参与判定。
- 锚点仍属于 `core/context`：它描述“上次请求覆盖了多少消息、实报多少”，是判定状态，不是 provider 事实。

### 4. 持久化兼容

- `sessionRecord.ts` 用独立的读取形状解析 `usage`，丢弃旧记录中的 `inputLimit/compactAt/pruneAt/pruneTarget`；写入仍走 `contextUsageSchema`。
- 状态快照与 `contextState.usage` 两条读取路径都做同样处理，避免旧会话因多余字段解析失败。

### 5. `AgentUsage` 留在 `status.ts`

`AgentUsage` 同时是 `step-finished` / `finish` 事件 payload 和 session item payload，不只服务事件。迁到 `events.ts` 只会让 `session/item.ts` 反向依赖事件模块，没有行为收益，本次不动。

明确不做：

- 不修改 256k / 216k / 172k / 40k 预算数值。
- 不按模型名、端点目录或“更大的窗口”推断上下文窗口。
- 不把 `totalTokens` 当作上下文占用（它含输出）。
- 不引入本地 tokenizer。
- 不在本次新增缓存命中的 UI 展示；明细先进入 step 结果、事件与 item，展示改造留待独立变更。

## 模块边界

- `core/model`：唯一 import AI SDK usage 类型的地方；只做归一化和口径函数。
- `core/agent`：唯一知道“一次模型请求结束”的地方；把事实挂到 step 结果、事件和宿主回调。
- `core/context`：唯一拥有预算、估算、剪枝、压缩与裁剪的地方；只消费数字，不拥有 usage。
- `core/transcript`：只存消息、item 和上下文判定状态；不定义 usage 语义。
- `packages/shared`：只放跨进程 DTO；`ContextUsage` 是展示快照，`AgentUsage` 是调用统计。
- `packages/ui`：只格式化，不计算预算，不读取 AI SDK 字段。

依赖方向保持单向：

```text
core/model/usage.ts  ←  core/agent  →  core/context（只传 number）
        ↑                    ↓
   AI SDK 类型        packages/shared DTO  ←  packages/ui
```

## 曾考虑的替代方案

- **继续由 `core/context/usageState.ts` 收集 usage：** 舍弃。上下文模块同时拥有事实和预算策略，正是判定与展示口径分裂的根源。
- **把 usage 放进 `core/transcript`：** 舍弃。transcript 负责消息与条目持久化，不定义 provider 返回字段。
- **直接跨层使用 AI SDK `LanguageModelUsage`：** 舍弃。事件、shared DTO 和 UI 会被迫依赖 SDK 类型，SDK 升级会扩散到所有消费方。
- **只保留裸 `inputTokens`：** 舍弃。无法解释缓存命中，也无法校验端点口径。
- **把 `AgentUsage` 迁到 `events.ts`：** 舍弃。它同时是 item payload，迁移会制造反向依赖且无收益。
- **删除 `ContextUsage.source: "estimate"`：** 舍弃。首个请求前没有 provider 实报，需要占位承载展示窗口；UI 已过滤该来源。
- **把判定下界改为 `input + output`：** 舍弃。锚点是“上一次请求的实际输入”，下一轮 assistant 输出已作为增量消息由估算覆盖，再加一次会系统性高估并提前压缩。

## 后果与防回退

- 状态行数字与压缩判定不再共享字段：展示读 `ContextUsage`，判定读 `usageAnchor`。
- 缓存/推理明细进入 `ModelUsage` 与 `AgentUsage`，但判定仍只取 `input.total`。
- 旧会话的 `usage` 多余字段在读取时被丢弃，不影响恢复。
- 防回退约束：
  - 不得在 `core/context` import `ModelUsage` 或 AI SDK usage 类型。
  - 不得让 `ContextUsage.usedTokens` 参与压缩判定。
  - 不得把 `inputTokenDetails` 明细再加到 `input.total`，也不得把 `outputTokenDetails` 再加到 `output.total`。
  - 不得把预算字段重新写回 `ContextUsage`。

## 验证

- 自动化验证（本次实跑）：
  - `pnpm --filter @answra/agent typecheck` 通过。
  - `pnpm --filter @answra/agent exec vitest run test/core/context test/core/model test/core/agent test/core/transcript/persistence`：29 个文件、194 个用例通过。
  - `core/model/usage.test.ts` 覆盖：缓存/推理明细保留、`totalTokens` 回退、明细缺失不写 0、无 usage 返回 `undefined`、明细不重复计入总数、事件 payload 不产生空明细对象。
  - `preparation.test.ts` 覆盖：同一 Turn 下一步复用上一步实报触发压缩、Turn 中止保留已提交实报、展示用 usage 不参与判定、剪枝后扣减 `savedTokens`。
  - `sessionRecord.test.ts` 覆盖：旧 `usage` 带预算字段时读取成功且字段被丢弃。
  - `pnpm --filter @answra/shared typecheck`、`pnpm --filter @answra/ui typecheck`、`pnpm --filter @answra/cli typecheck` 通过。
  - `pnpm --filter @answra/ui exec vitest run test/contextUsage.test.ts test/conversationView.test.ts`：33 个用例通过。
  - `pnpm --filter @answra/cli exec vitest run test/tui/chrome/statusLine.test.tsx test/tui/app/viewStore.test.ts test/tui/app/tui.compaction.test.tsx`：25 个用例通过。
  - 提交前复跑：`pnpm typecheck`（15 个包）、`pnpm db:check`、`pnpm test`（agent 1073、cli 554、ui 474、shared 119）、profiles/architecture/tokens 检查通过。
- 需要的实机验证：
  - 用真实端点跑一个命中缓存的请求，确认 `inputTokenDetails.cacheReadTokens` 非零，且状态行 `usedTokens` 等于 `inputTokens` 而不是明细之和。
  - 用真实 CLI 会话跑多 step Turn，确认状态行与压缩判定数字同源，超过 216k 时按预期压缩。
  - 恢复一份改动前的会话，确认 `usage` 旧字段不影响加载。

## 风险

- AI SDK 6.0.303 的类型注释声明 `inputTokens` 是总输入、`outputTokens` 是总输出；真实端点是否完全遵循仍需实机确认。若某端点口径不同，只改 `normalizeModelUsage` 并在 `usage.test.ts` 锁定，不扩散到上下文模块。
- `ContextUsage` 收缩属于跨包但可读兼容的改动：旧记录会丢弃字段，新代码不再读取它们；其他宿主若曾读取这些字段会失去数据，需要在读取处改用 `ContextBudgetPolicy`。
- 判定下界改为只读锚点后，展示用 usage 不再兜底；若某条链路漏了 `recordStepFinished`，判定会退回估算。该行为由 `preparation.test.ts` 的“展示 usage 不参与判定”用例锁定，属于有意的语义。
