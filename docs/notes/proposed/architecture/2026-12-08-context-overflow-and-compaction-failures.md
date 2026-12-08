# Note：上下文压缩与超限恢复的现状与待定方向

状态：提案

> 本文只记录现状、真实证据与候选方向，**暂不实施**。工具侧的单次结果预算已单独成文并实施：[单次工具输出的统一字节预算](../../implemented/architecture/2026-12-08-tool-output-budget.md)。

## 问题

### 1. 触发点与硬上限是同一条线

`resolveContextBudget` 的默认值（256k 窗口）：输出 20k + 安全 12k + 固定开销 8k = 40k，于是 `inputLimit = 216,000`；而 `compactAt = min(contextWindow - compactionBuffer, inputLimit)` 也算出 216,000。`pruneAt = 172,000`，`pruneTarget = 40,000`，`postCompactTarget = 16,000`，`summaryMaxTokens = 4,000`。

后果：只有请求已经顶到“不能再发”的那条线才会开始压缩。压缩一旦失败，没有可发送的中间状态。

### 2. 压缩请求自己也会超限，而重试只丢一条消息

- 摘要输入由整段 transcript 渲染而成（`core/context/compaction/transcript.ts`）；`summaryMaxTokens = 4,000` 只约束**输出**，不约束输入。
- 摘要请求超限时，`core/context/compaction/compact.ts` 的循环调用 `dropOldestSummaryMessage`，**每次只丢最旧的一条消息**。
- 如果最新一条消息本身就很大（一个回合里多次工具调用 + 大结果），丢旧消息不解决问题，循环最终抛错，压缩记为 `failed`。
- 压缩失败分支里 `final = trimContextRequest(initial.request, budget)`：`trimContextRequest` 只按完整回合丢弃，且**永不丢最新回合**；仍 ≥ `inputLimit` 时抛 `ContextLimitExceededError`，用户看到的就是“压缩总是出错”。

### 3. 熔断把“超限恢复”也一起关掉

`core/context/compaction/compactor.ts`：连续 3 次失败 → 写 `compactionRetryAt`，冷却 5 分钟。

`recoverRequest`（`core/context/preparation.ts`）固定传 `forceCompact: true`，但 `force` **不绕过熔断**；绕过熔断的是另一个参数 `bypassFailureBreaker`，目前只有手动压缩用。因此 provider 已明确报超限时，熔断打开会让 `prepare` 直接返回 `skipped: breaker-open`，`recoverRequest` 返回 `undefined`，原始 provider 错误落成终态。

### 4. 估算与实报都可能和真实值差很远

压缩判定用 usage 锚点 + 估算的较大者。证据会话里出现 `estimatedTokens = 859,668`、`measuredTokens = 62,298`，而 provider 实际报 `prompt has 1,244,745 tokens`。估算偏高（多压）和实报偏低（压不动）会同时出现，任何只依赖其中之一的判据都不可靠。

### 5. 没有“每个 run 只恢复一次”的规则

`core/session/turnExecutor.ts` 收到 `continuation === "context-recovered"` 时只是 `index += 1; continue;`，没有恢复计数器。

实际约束只有两个：

- 压缩熔断（连续 3 次失败后 5 分钟内不再尝试）；
- `MAX_TOOL_STEPS = 20`：`toolStepIndex` 达到 20 后强制 `toolChoice: "none"` 做纯文本收尾。

另外，本仓库的 `run` 是 `core/run/registry.ts` 里的 `RunRegistry`：只登记 `runId` + `AbortController`，负责进程内取消与完成等待，**不持有上下文事实、不持久化、进程重启不恢复**。把“恢复次数”挂在 run 上会放错层：Turn 结束就丢，且 CLI/desktop 无法共享。要做次数上限，应该显式放在 Turn 的 step 循环里，而不是借用 run 概念。

### 证据

真实会话 `43d45def-895c-4a15-8320-26b483fda3a8`：seq 480/481 的工具结果 1,299,410 / 1,879,891 chars；provider 报 `prompt has 1244745 tokens`；压缩失败时 `estimatedTokens=859668`、`measuredTokens=62298`、`triggerTokens=216000`；失败后请求只剩 14.6k token（system + 时间提醒）。

## 参考：Codex 的做法

对 `D:\apps\codex` 的核对结果：

| 维度 | Codex 做法 | 位置 |
| --- | --- | --- |
| 压缩触发 | 用 provider 上报 token；90% 触发、95% 硬顶 | `core/src/session/context_window.rs`、`protocol/src/openai_models.rs` |
| 压缩请求超限 | 丢最旧一条 history item 后重试，直到只剩一条 | `core/src/compact.rs` |
| 摘要输入 | 按 token 预算裁片段，不维护多级策略 | `core/src/compact_remote_v2.rs` |
| 正常回合的额外恢复阶梯 | 没有；依赖有界工具结果 + 主动压缩 | — |
| 工具结果上界 | 写入 history 时按模型 `truncation_policy` 截断，默认 10,000 bytes | `core/src/context_manager/history.rs`、`utils/output-truncation/src/lib.rs` |

关键差别：Codex 的**触发点低于硬上限**（90% vs 95%），压缩请求自身超限时**丢整条 history**而不只是摘要输入里的一条消息。我们的两个默认值恰好都卡在“顶格才动”和“只丢一条”上。

## 涉及范围

- 代码/模块（仅作为将来可能的落点，本文不改）：
  - `apps/agent/src/core/context/budget.ts`：触发点与硬上限的关系。
  - `apps/agent/src/core/context/compaction/compact.ts`：摘要请求超限时的降级粒度。
  - `apps/agent/src/core/context/compaction/compactor.ts`：熔断与 `force` 语义。
  - `apps/agent/src/core/context/preparation.ts`：压缩失败后的分支与 `recoverRequest`。
  - `apps/agent/src/core/session/turnExecutor.ts`：恢复循环与次数上限。
- UI：压缩失败文案已可复制（上一批修复），本文不改。
- 不在本文范围：单次工具结果预算，见另一份 Note。

## 提案

**本文不提交实施。** 下面只是候选方向，需要先确认取舍，再单独写实施 Note。

- **方向 A：把触发点提前，留出可发送的中间状态。** `compactAt` 从 `inputLimit` 解耦，改成 `inputLimit` 的 85%–90%（Codex 是 90%/95%）。压缩失败时仍有低于硬上限的请求可以发。
- **方向 B：压缩请求自己也要有预算。** 摘要输入超限时，先按现有 `pruneOldToolResults` 清理旧工具结果，再按回合丢最旧，而不是只丢一条消息；仍超限才失败。
- **方向 C：provider 报超限时允许一次绕过熔断的强制压缩。** 熔断本意是避免连续烧钱失败，但“provider 已明确报超限”与“阈值触发失败”不是同一个信号。
- **方向 D：在 Turn 内显式限制恢复次数（例如 1 次），不再依赖熔断和 20 步工具上限间接约束。**
- **方向 E：压缩失败后的无摘要降级。** 省略当前请求里的旧工具结果 + 丢最旧回合，目标 `postCompactTarget`；仍超限则失败。代价是丢旧上下文，但会话可继续。

需要确认的问题：

1. 触发点提前到多少？提前会带来更频繁的摘要与更早的信息损失。
2. 压缩请求超限时，先清工具结果还是先丢最旧回合？两者都会改变摘要覆盖范围。
3. 熔断打开时，是否接受“每次 provider 超限允许一次绕过熔断的强制压缩”？
4. 是否要显式限制每 Turn 的恢复次数？如果要，放在 `turnExecutor` 的 step 循环里，不放在 `RunRegistry`。
5. 是否接受 E 的代价：压缩失败时丢旧回合，但本轮继续。

## 模块边界

- `core/context/budget.ts`：只算阈值，不读 store、不判断是否压缩。
- `core/context/compaction/`：只负责“摘要输入是否可控、摘要请求怎么降级”，不决定 Turn 是否失败。
- `core/context/preparation.ts`：唯一编排点，决定压缩失败后的去向。
- `core/session/turnExecutor.ts`：唯一拥有“本 Turn 还能不能再来一次”的地方。
- `core/run/registry.ts`：只做进程内取消，不承载恢复计数或上下文事实。

## 曾考虑的替代方案

- **完全照抄 Codex 的 90%/95%：** 不能直接套用。我们的 `compactAt` 与 `inputLimit` 目前算出来相等，只改百分比仍然要在两个口径之间建立新关系；需要先决定“预算是按窗口还是按输入上限”计算。
- **直接放大 `contextWindow` 或 `inputLimit`：** 舍弃。压缩失败发生在“摘要请求自身超限”，放大窗口只会把失败点推迟，不解决降级粒度。
- **压缩失败一律 fail-closed（现状）：** 舍弃。用户已实测整轮失败，且错误只能落在 provider 原文上。
- **把恢复次数记在 `RunRegistry`：** 舍弃。run 只存在于进程内，不持久化、不持有上下文事实；Turn/Step 才是正确归属。
- **压缩失败后无限重试：** 舍弃。每次重试都要一次完整摘要请求，成本高且大概率同样超限；必须有明确次数与终止条件。

## 验收标准

若将来采用任一方向，至少覆盖：

- 可观察结果：
  - 正常长会话在到达硬上限**之前**触发一次压缩，成功后 usage 为 `compaction`。
  - 摘要请求自身超限时能按选定粒度降级；降级后请求低于 `inputLimit` 并成功发送。
  - 熔断打开且 provider 报超限时，按选定策略继续或给出明确错误，不出现“跳过压缩后直接失败”的含糊路径。
  - 单个最新回合本身就超过 `inputLimit` 时，错误文本包含估算值与上限，且可在 TUI 中查看与复制。
- 自动化验证：
  - `apps/agent/test/core/context/preparation.test.ts`：压缩成功、跳过、失败、熔断四条路径；恢复后的 usage `source` 语义。
  - `apps/agent/test/core/context/compaction/*`：摘要输入超限的丢最旧粒度；只剩一条时的终止。
  - `apps/agent/test/core/session/turnExecutor.test.ts`：若引入次数上限，验证恢复一次后不再循环。
- 实机验证：
  - 一个真实长会话跨过触发点，确认压缩成功率与失败后的可恢复性。

## 风险

- **触发点提前** → 摘要更频繁、成本更高、旧信息更早被摘要替换。
- **压缩请求降级** → 摘要覆盖面变小，摘要质量下降。
- **绕过熔断** → 重复失败的成本风险；需要次数上限兜底。
- **无摘要降级** → 丢失旧回合上下文，用户可能感知为“忘了前面”。
- **次数上限过严** → 本可恢复的超限直接失败。

## 待确认

用户明确要求压缩部分先不实施、先复核“为什么总是出错”。本文即该复核材料；确认方向后再拆出实施 Note，并按仓库门禁补测试与实机证据。
