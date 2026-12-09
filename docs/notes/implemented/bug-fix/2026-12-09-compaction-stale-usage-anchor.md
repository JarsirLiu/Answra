# Note：压缩后不得沿用压缩前的实报下界

状态：已实施

## 问题

同一个 Turn 里，自动压缩成功后紧接着的下一步会再压一次。

用户看到的是：一次长工具循环里连续冒出两次压缩行，第二次几乎没有可摘要的内容，摘要模型被白调一次；在小预算会话里这会连成串，把 Turn 拖慢，也让压缩状态行反复闪。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/context/preparation.ts`：压缩成功后丢弃本 Turn 已测得的实报。
  - `apps/agent/src/core/context/usageAnchor.ts`：新增 `discardMeasured`。
  - `apps/agent/src/core/context/usageState.ts`：新增 `discardMeasuredInputTokens`。
- 测试：`apps/agent/test/core/context/preparation.test.ts`、`apps/agent/test/core/agent/providerStepRunner.test.ts`、`apps/agent/test/core/context/plan.test.ts`。
- UI/进程/协议/持久化表面：无变化，不动快照字段与协议。
- 相关 Note：[上下文压缩的可靠性缺口与观测提案](../../proposed/bug-fix/2026-12-08-context-compaction-reliability.md)（第 2 项）、[压缩条目必须走条目漏斗发布](./2026-12-09-compaction-item-durable-publish.md)。

## 根因

`compactionStage` 的触发判定取 `max(本地估算, provider 实报下界)`。实报下界来自 `ContextUsageAnchorTracker.latestMeasured`，它保存的是本 Turn 内最近一步的实报输入量，只在 `recordStepFinished` 时更新。

压缩发生在 step 内部：`compactContext` 重建了模型投影，同时把持久化的 `usageAnchor` 清掉，但没有清内存里的 `pending.latest`（那是另一份数据）。于是下一步判定仍拿到「压缩前那张大投影」的实报值，与新投影完全无关，却因为 `max()` 取大把 `finalRequestTokens` 顶过 `compactAt`，再压一次。

`recordStepFinished` 之前不会更新它，因此这个错误值在整个 step 内都有效。

## 决定

压缩成功（`compaction.status === "compacted"`）时调用 `discardMeasured`，只清 `pending.latest`，**保留 `pending.staged`**。

保留 `staged` 是关键：它是请求发出前登记的估算，本 Turn 结束提交锚点时还要用它。`discardMeasured` 与 `recordTurnFinished` 的「整条 pending 删除」因此是两个不同语义，不能合并。

## 修复

- `ContextUsageAnchorTracker.discardMeasured(conversationId)`：只置 `pending.latest = undefined`，不动 `staged`，不删 `pending` 本身。
- `ContextStateCoordinator.discardMeasuredInputTokens`：转发到 tracker。
- `ContextPreparation.prepare`：管线返回后，若压缩结果为 `compacted`，立刻丢弃实报，再计算 `finalTokens` 与写回用量。

## 曾考虑的替代方案

- **在 `compactContext` 里直接删掉整个 `pending`：** 舍弃。会连 `staged` 一起丢掉，本 Turn 结束时就没有估算可提交，锚点会在压缩后的 Turn 上静默停更。
- **判定时判断「实报是否属于当前投影」：** 舍弃。需要给实报附上投影版本号，等于新造一层版本状态；丢弃一次实测值更简单，下一步会重新测得。
- **让 `latestMeasured` 在压缩后立刻失效但不主动清理，靠 `coveredMessages` 比对识别：** 舍弃。`coveredMessages` 是估算侧的字段，用它判别实报归属是错配，且判定路径会散到 `stages.ts`。
- **接受连压两次：** 舍弃。第二次摘要几乎没有新增内容，纯粹是一次模型调用开销，且用户可见。

## 后果与防回退

- 压缩成功后的下一步只使用本地估算或新实报，不得再引用压缩前的实报下界。
- `discardMeasured` 必须保留 `staged`；改成删 `pending` 会让 Turn 末锚点提交失效。
- 自动压缩与手动压缩都走这条路径，二者行为一致。
- 该修复只影响同一个 Turn 内的判定，跨 Turn 的锚点语义未变。

## 验证

- `apps/agent/test/core/context/preparation.test.ts`「does not reuse a measurement taken before compaction on the next step」：修复前红（摘要生成被调用 2 次），修复后绿（1 次）。
- 「keeps compaction boundaries monotonic across repeated compactions」：连续压缩后 `seq`、`throughSeq`、`messageCount` 单调，`retainedUserItemIds` 无重复，摘要恰好调用 2 次（对应两次真实压缩，不因旧实报多调）。
- 「keeps the post-compaction projection order after a second compaction」：第二次压缩后投影顺序仍是「保留用户消息 → 摘要 → 尾段」。
- `apps/agent/test/core/agent/providerStepRunner.test.ts`「prepares and gates the context of every step request before streaming」：固定每个 Step 的顺序为 `prepare → assert → stream`，即判定发生在每次请求模型之前，而不是 step 结束时。
- 命令：`pnpm --filter @answra/agent test`（158 文件 / 1270 用例全过）。
