# Note：上下文压缩的可靠性缺口与观测提案

状态：提案

## 问题

压缩“一直有问题”，但当前实现无法回答三个基本问题：

- 这次请求为什么压了 / 为什么没压？
- 压缩选中了哪些消息、摘要输入实际装进了多少、省略了多少？
- 摘要是否完整，失败后请求是否还会以原样发出？

现有代码里已定位到三处具体缺口（两处缺陷、一处策略权衡），另有一个方向（摘要结构化约束）经评估不建议做。本 Note 只记录问题和方案，不改代码。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/context/compaction/plan.ts`（区间选择与跳过原因）
  - `apps/agent/src/core/context/compaction/compact.ts`（摘要输入、生成、写回）
  - `apps/agent/src/core/context/compaction/summaryInput.ts`（摘要输入按 token 取块）
  - `apps/agent/src/core/context/convergence/stages.ts`（触发判定）
  - `apps/agent/src/core/context/usageAnchor.ts`（provider 实报的生命周期）
- UI/进程/协议/持久化表面：**不新增**共享快照字段，不改远程协议。
- 相关 Note：`docs/notes/implemented/architecture/2026-12-08-context-overflow-and-compaction-failures.md`（D13：清理默认关闭、阶段管线）。

## 提案

按风险与证据强度排序，四项可独立实施：

### 1. checkpoint 失效必须可恢复（缺陷）

现在 `messagesAfterCheckpoint` 按 `throughMessageId` 找不到消息就返回 `undefined`，`decideCompaction` 立刻以 `checkpoint-invalid` 跳过；投影同时退回全量 transcript。结果是：该 checkpoint 一直失效，压缩永远不再发生，且没有任何提示。

提案：在读取状态时校验 checkpoint 边界，失效则丢弃旧 checkpoint（或按当前 transcript 重建边界）并记录一次性诊断；不要在每次请求里重复返回同一个跳过原因。

### 2. 触发判定不依赖陈旧实报（缺陷，影响有界）— 已实施

`compactionStage` 用 `max(本地估算, provider 实报下界)` 判定，而 `latestMeasured` 在同一 Turn 的压缩成功后不会更新，直到 step 结算。压缩后紧接着的请求可能被旧下界再次顶过阈值，多压一次。

提案：压缩成功并重建请求后，清空该会话的待定实报（或标记为不适用于新投影），下一次判定只使用与当前投影同源的估算或新实报。

**已实施**，见 [压缩后不得沿用压缩前的实报下界](../../implemented/bug-fix/2026-12-09-compaction-stale-usage-anchor.md)：`ContextUsageAnchorTracker.discardMeasured` 只清 `pending.latest` 并保留 `pending.staged`，由 `ContextPreparation` 在 `compaction.status === "compacted"` 时调用。回归用例固定「同一 Turn 压缩后下一步不再压第二次」。

### 3. 摘要输入按角色分层预算（策略权衡）

`planSummaryInput` 从最新消息向前取连续块，装不下的更旧消息直接计入 `omittedMessages`。工具输出很大时，可能只装进最新一条；清理默认关闭后，这个风险被放大。

提案：先按内容类型分配预算——系统/用户消息（尤其约束与目标）优先保留，工具结果先按单条上限截断或替换为占位，再按剩余预算从新到旧取块。任何情况下不得静默省略最新一条用户消息。

### 4. 压缩决策证据可被宿主观察（观测）

现在只有压缩真正开始时才写 lifecycle 状态；`below-threshold`、`checkpoint-invalid`、`breaker-open` 三类跳过不落任何痕迹，也没有计划规模与耗时。

提案：在 `ContextCompactor` 出口产出一份只含 token 与计数的决策证据（触发值、阈值、待处理/摘要/省略/保留条数、摘要输入输出 token、跳过原因、耗时），通过宿主注入的 observer 输出；默认无 observer 即无副作用。

约束：**不进入共享快照**。`conversationSnapshotSchema` 是 `strictObject`，远程 controller 用同一 schema 严格解析，新增字段会让旧端解析失败。日志落点由宿主决定：CLI 写本地 JSONL，桌面写进程日志；两者都不改协议。

### 明确不做：摘要结构化约束

摘要现在是自由文本，仅受 prompt 要求、非空校验和 token 上限约束。提案不新增 JSON / 固定小节校验，理由见“曾考虑的替代方案”。

## 根因

1. **checkpoint 失效**：`messagesAfterCheckpoint`（`core/transcript/contextCheckpoint.ts`）以消息 ID 定位边界，找不到即返回 `undefined`；`decideCompaction`（`compaction/plan.ts`）把 `undefined` 直接映射为 `checkpoint-invalid`，投影（`core/context/projection.ts`）在 `tail` 为 `undefined` 时回退全量消息。三处都没有恢复路径。
2. **陈旧实报**：`ContextUsageAnchorTracker.latestMeasured`（`core/context/usageAnchor.ts`）只保存内存待定值，`recordStepFinished` 才更新；压缩发生在 step 内，`compactContext` 清理 `usageAnchor` 时没有同步清理内存待定值。
3. **摘要输入取块**：`planSummaryInput`（`compaction/summaryInput.ts`）只做“最新连续块 + 预算”选择，没有内容类型优先级。

## 修复

- 第 1 项：在 `ContextPreparation` 读取状态后校验 checkpoint 是否落在当前 transcript 内；失效时删除该 checkpoint（保留后续可用 checkpoint 的语义需单独确认）并让本次请求重新走正常压缩判定。
- 第 2 项：压缩成功后清空该会话的待定实报；不为跨投影的旧值保留“保守下界”。
- 第 3 项：给 `planSummaryInput` 增加按角色的预算分配；工具结果先裁剪再参与取块，用户消息不因工具结果被挤出。
- 第 4 项：新增决策证据类型与 observer 端口，排在 `ContextCompactor.prepare` 的唯一出口；宿主接线另行提交。

## 曾考虑的替代方案

- **把决策证据加进快照字段，让 UI 直接展示**：被否决。共享 schema 为 `strictObject`，远程 controller 用同一 schema 解析；新增字段会让旧端在解析快照时直接失败，属于协议破坏。观测走宿主注入的日志端口，不动协议。
- **摘要输出要求固定 JSON / 固定小节并校验、缺项重试**：被否决。校验只能证明标题存在，不能证明内容覆盖；缺项重试会把压缩时长和失败率一起抬高。当前没有“摘要缺项导致故障”的样本，先补观测再判断。
- **每次模型请求都写一条决策日志**：被否决为默认行为。一个 Turn 内可有多轮工具循环，逐请求记录会产生大量低价值行；只记录“实际压缩”和“已到阈值但跳过”两类。
- **压缩失败后直接拒绝本轮请求**：暂不采纳。会改变用户可见行为，需要单独的产品决定；当前仍由 `inputLimit` 兜底。

## 验收标准

- 可观察结果：给定同一段 transcript，能看到每次实际压缩与“到阈值但跳过”的触发值、阈值、待处理/摘要/省略条数、耗时。
- 自动化验证：checkpoint 失效后下一次请求能重新压缩；压缩成功后同一 Turn 的下一请求不会因旧实报再次压缩；摘要输入预算下用户消息不被工具结果挤出。
- 需要的实机验证：真实 provider 的长工具循环会话，确认压缩不再重复触发、摘要覆盖用户约束。

## 风险

- checkpoint 失效可能来自删除消息等正常操作；自动丢弃旧 checkpoint 会让摘要范围回退到更早的消息，需要确认“丢弃还是重建”的语义。
- 分层预算可能让最新工具结果被裁剪，模型需要重新读取；这是用“可重取的内容”换“不可重取的约束”。
- observer 是宿主能力，未接线的宿主仍然看不到证据；默认无副作用不等于默认可观测。
