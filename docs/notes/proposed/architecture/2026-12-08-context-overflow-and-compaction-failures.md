# Note：上下文压缩与超限恢复的现状与待定方向

状态：提案

> 本文只记录现状、真实证据与候选方向，**暂不实施**。工具侧的单次结果预算已单独成文并实施：[单次工具输出的统一字节预算](../../implemented/architecture/2026-12-08-tool-output-budget.md)。

## 问题

### 1. 触发点与硬上限是同一条线

`resolveContextBudget` 的默认值（256k 窗口）：输出 20k + 安全 12k + 固定开销 8k = 40k，于是 `inputLimit = 216,000`；而 `compactAt = min(contextWindow - compactionBuffer, inputLimit)` 也算出 216,000。`pruneAt = 172,000`，`pruneTarget = 40,000`，`postCompactTarget = 16,000`，`summaryMaxTokens = 4,000`。

后果：只有请求已经顶到“不能再发”的那条线才会开始压缩。压缩一旦失败，没有可发送的中间状态。这不是某一组默认值的巧合：`compactionBuffer` 恰好等于 `maxOutputTokens + safetyTokens + fixedOverheadTokens`，三项都按同一比例缩放，因此**默认策略下对任意窗口都有 `compactAt == inputLimit`**。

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

### 6. provider 超限恢复会丢掉“已经裁剪成功”的请求（P0）

`recoverRequest` 只返回 `compaction.status === "compacted"` 的结果：

```ts
return prepared.compaction.status === "compacted" ? prepared.request : undefined;
```

但 `prepare` 在压缩失败或熔断跳过时，仍会执行 `trimContextRequest(initial.request, budget)` 并得到一个低于 `inputLimit` 的 `final`。也就是说：**请求已经被裁剪到可以发送，恢复入口却把它丢掉，最终仍把 provider 的原始超限错误落成终态。** 证据会话里“失败后请求只剩 14.6k token”正好落在这条路径上。

这不是理论问题：`ContextPreparation.prepare` 已经 `savePreparedStatus()` 并 `stage()` 了这个最终请求，`recoverRequest` 却返回 `undefined`。裁剪水印和状态可能已经被写入，但请求从未发出。

### 7. 最新一条消息无法被缩小（P0）

- `dropOldestSummaryMessage` 在只剩一条消息时返回 `undefined`，摘要请求循环随即抛错；
- `trimContextRequest` 的 `dropOldestTurn` 只丢“第一轮到下一轮 user 之间”的完整旧回合，**永不丢当前回合**。

因此，如果最新一条消息本身就超过窗口（用户粘贴大段文本、模型回显大段内容作为工具输入），两条降级路径都会失败。`retainedUserMessages` 里对用户消息的 20k 截断帮不上忙，因为摘要循环根本不走到“丢弃当前消息、用截断副本继续”的分支。

### 8. 小窗口下固定保留预算会直接压爆（P0）

`RETAINED_USER_MESSAGE_TOKEN_BUDGET = 20_000` 是固定值，不随 `inputLimit` 缩放。`contextWindow = 32k` 时 `inputLimit` 约 27k，摘要 + 保留用户消息的受保护前缀已经约 22k；`trimContextRequest` 又通过 `preserveLeadingMessages` 禁止裁掉这段前缀，剩余空间不足以容纳当前回合时直接抛 `ContextLimitExceededError`。8k 窗口更不可能成立。

### 9. 摘要输入没有预算，超限重试是逐条 provider 往返（P1）

摘要输入由整段待压缩 transcript 渲染，调用前不做 token 预算。每次 provider 报超限，只丢最旧一条消息，再发一次完整摘要请求。100 条待压缩消息就可能产生 100 次往返；每次都可能很慢，期间没有进度，最终还可能因为只剩最新消息而失败。

### 10. 摘要输出没有传 `maxOutputTokens`（P1）

`ContextCompactor` 调用的 `generateText` 不传 `maxOutputTokens`；`summaryMaxTokens = 4,000` 只在生成之后由 `enforceSummaryBudget` 检查。模型可以先产出超长摘要，再触发第二次“缩短”请求，最后才确定性截断。两次请求都可能计入成本与延迟。

### 11. 丢消息后 checkpoint 仍然覆盖被丢消息（P1）

`compactContext` 在摘要输入超限时把 `messagesToSummarize` 逐条丢掉，但 `createCheckpoint` 使用的是原始 `plan.messagesToSummarize`，`throughMessageId` 仍然指向原始最后一条消息。被丢掉、从未进入摘要的消息就这样被“边界越过”；目前只有 prompt 里一句“已省略最早的 N 条消息，请在摘要中标注不完整”，没有任何持久化标记。模型若忽略该指令，信息损失不可见。

### 12. 恢复次数没有上限（P1）

恢复成功后 `turnExecutor` 只 `index += 1`。如果压缩成功但估算仍不准、provider 下一步继续报超限，就会再次完整压缩；一个 Turn 最多可以重复到 `MAX_TOOL_STEPS`（20 次），每次都产生一次摘要请求。应显式限制每 Turn 的恢复次数，并在耗尽后给出明确错误。

### 13. 工具调用输入本身没有预算（P1）

刚实施的单次工具结果预算只约束 `modelContent`；transcript 投影与摘要输入还会读取 `part.input`（`tool-call` 参数），这部分没有统一上界。`edit` 的 schema 允许 `old_string` / `new_string` 各 1 MiB，用户消息文本也没有上限。它们会进入模型请求和摘要请求，可能再次触发同一套“摘要超限 → 丢消息 → 只剩最新消息 → 失败”的链条。工具结果有界不等于上下文输入有界。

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
- **方向 B：压缩请求自己也要有预算。** 调用摘要前先用本地 token 估算把输入裁到预算内（优先清旧工具结果，再按回合丢最旧，必要时按消息截断），把 provider 超限降级为“估算失准时的兜底”，而不是主路径；每次压缩最多允许少量 provider 重试。
- **方向 C：provider 报超限时允许一次绕过熔断的强制压缩。** 熔断本意是避免连续烧钱失败，但“provider 已明确报超限”与“阈值触发失败”不是同一个信号。
- **方向 D：在 Turn 内显式限制恢复次数（例如 1 次），不再依赖熔断和 20 步工具上限间接约束。**
- **方向 E：压缩失败后的无摘要降级。** 省略当前请求里的旧工具结果 + 丢最旧回合，目标 `postCompactTarget`；仍超限则失败。**最小修复：`recoverRequest` 在压缩失败/熔断但 `trimContextRequest` 已成功时返回这个裁剪后的请求，而不是丢弃它。**
- **方向 F：让“保留用户消息”预算随窗口缩放。** `RETAINED_USER_MESSAGE_TOKEN_BUDGET` 改为按 `inputLimit` 的比例计算，并让 `trimContextRequest` 在必要时允许裁掉保留副本，而不是把受保护前缀做成不可压缩的硬块。
- **方向 G：给最新消息一条降级路径。** 摘要输入只剩一条仍超限时，允许按 token 预算截断该条消息（带明确省略标记）后完成摘要；正常请求侧同样需要一个“当前回合被截断”的显式结果，而不是直接抛 `ContextLimitExceededError`。
- **方向 H：压缩输出显式限长。** `generateText` 传 `maxOutputTokens: summaryMaxTokens`，缩短请求同样限长；`enforceSummaryBudget` 只作为最后兜底。
- **方向 I：把省略记录写进 checkpoint。** 摘要输入丢弃消息时，checkpoint 至少持久化 omission 数/ID，并把它注入摘要正文或投影提示；不要让 `throughMessageId` 在没有任何标记的情况下越过未摘要内容。
- **方向 J：给工具输入与用户消息加边界。** 至少对 `edit` 的输入做写入前的上下文预算校验，并把超大用户消息标成显式错误或截断副本；不能只约束工具结果。

需要确认的问题：

1. 触发点提前到多少？提前会带来更频繁的摘要与更早的信息损失。
2. 压缩请求超限时，先清工具结果还是先丢最旧回合？两者都会改变摘要覆盖范围。
3. 熔断打开时，是否接受“每次 provider 超限允许一次绕过熔断的强制压缩”？
4. 是否要显式限制每 Turn 的恢复次数？如果要，放在 `turnExecutor` 的 step 循环里，不放在 `RunRegistry`。
5. 是否接受方向 E 的代价：压缩失败时返回裁剪后的请求，丢掉部分旧上下文，但本轮继续？
6. 最新一条消息本身超限时，是拒绝输入、截断当前消息，还是只允许用户手动处理？这决定了方向 G 的边界。
7. 固定 20k 的保留用户消息预算是否改成按窗口比例缩放？缩放比例多少？
8. 工具调用输入（尤其 `edit`）是否也要纳入统一上下文预算？如果纳入，是拒绝超大调用还是截断？
9. 摘要省略的消息是否必须写入 checkpoint（而非只依赖模型在摘要里自述）？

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
  - 压缩失败但 `trimContextRequest` 已得到可发送请求时，按选定策略返回该请求或明确失败，不出现“已经裁剪好却丢弃”的路径。
  - 熔断打开且 provider 报超限时，按选定策略继续或给出明确错误，不出现“跳过压缩后直接失败”的含糊路径。
  - 单个最新回合/超大用户消息本身就超过 `inputLimit` 时，按方向 G 得到截断结果或明确错误，不静默失败。
  - 小窗口（32k）下保留用户消息 + 摘要前缀不会独占输入预算。
  - 单个 Turn 的恢复次数有明确上限，耗尽后错误可读。
  - 错误文本包含估算值与上限，且可在 TUI 中查看与复制。
- 自动化验证：
  - `apps/agent/test/core/context/preparation.test.ts`：压缩成功、跳过、失败、熔断四条路径；**压缩失败但裁剪成功时 `recoverRequest` 的返回值**；恢复后的 usage `source` 语义。
  - `apps/agent/test/core/context/compaction/*`：摘要输入超限的预裁剪粒度、单次压缩的 provider 调用次数上限、只剩一条时的截断/终止、checkpoint omission 标记、`maxOutputTokens` 传递。
  - `apps/agent/test/core/context/trim.test.ts`：最新回合超限、保留前缀不可压缩、32k 窗口保留预算。
  - `apps/agent/test/core/session/turnExecutor.test.ts`：恢复次数上限，恢复一次后不再循环。
  - `apps/agent/test/core/context/budget.test.ts`：触发点低于硬上限的比例与派生关系。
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
