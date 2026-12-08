# Note：上下文超限与压缩的收敛实施方案

状态：提案

> 状态说明：待评审；通过后按 P0 → P2 实施。

> 本文把此前的问题清单与候选方向收敛为**一套可实施、可验收的方案**。工具侧的单次结果预算已单独成文并实施：[单次工具输出的统一字节预算](../../implemented/architecture/2026-12-08-tool-output-budget.md)。本文不重复工具结果预算。

## 问题

以下为已复核的事实。

1. 默认预算下对任意模型容量都有 `compactAt == inputLimit`，压缩只能在“已经不能再发”的线上启动。
2. 摘要输入没有 token 预算；provider 报超限时每次只丢一条最旧消息，重试是逐次 provider 往返；最新消息本身超限时无路可退。
3. `trimContextRequest` 只丢完整旧回合，永不缩小当前回合。
4. `recoverRequest` 只在 `compaction.status === "compacted"` 时返回请求；压缩失败/熔断时即便 `trimContextRequest` 已得到可发送请求也返回 `undefined`。
5. 压缩熔断会挡住“provider 已明确报超限”的恢复；`force` 不绕过熔断。
6. `turnExecutor` 对 `context-recovered` 没有次数上限。
7. 摘要生成没有传 `maxOutputTokens`；摘要输入丢弃消息后 checkpoint 仍无标记地越过被丢内容。
8. `RETAINED_USER_MESSAGE_TOKEN_BUDGET` 固定 20k，不随模型容量缩放。
9. 工具调用输入（尤其 `edit` 的 `old_string`/`new_string`）与用户消息文本没有上下文边界。
10. `prepare` 返回后，`providerStepRunner` 仍会把 pending images 追加到请求；这些内容没有经过本次预算/裁剪，因此“每个请求都严格过预算层”目前并不成立。

证据会话 `43d45def-895c-4a15-8320-26b483fda3a8`：seq 480/481 工具结果 1,299,410 / 1,879,891 字符；provider 报 `prompt has 1244745 tokens`；压缩失败记录 `estimatedTokens=859668`、`measuredTokens=62298`、`triggerTokens=216000`；失败后本地请求只有 14.6k token。最后一条正是第 4 条“算出来又丢掉”的直接证据。

## 涉及范围

- 代码/模块：`apps/agent/src/core/context/budget.ts`、`preparation.ts`、`trim.ts`、`tokenEstimate.ts`、`usageState.ts`、`compaction/{compact,compactor,plan,transcript}.ts`、`core/transcript/{contextCheckpoint,projection}.ts`、`core/transcript/persistence/sessionRecord.ts`、`core/session/{contracts,turnExecutor,stepExecutor,sessionAssembly}.ts`、`core/agent/{providerStepRunner,runtime}.ts`、`core/model/modelTransport.ts`。
- UI/进程/协议/持久化表面：不新增 IPC / 远程字段；只给 `ContextCheckpoint` 与持久化 schema 增加可选字段（旧记录可读）。CLI 与桌面共用同一 Agent 运行时，行为一致。
- 相关 Note：`docs/notes/implemented/architecture/2026-12-08-tool-output-budget.md`（单次工具结果预算）。

## 提案

### 目标与非目标

目标：

- 正常长会话在到达硬上限之前触发压缩，压缩失败时仍有可发送的中间状态。
- 任何一条降级路径都不会因为“最新一条消息太大”而无路可走。
- 每次 provider 往返都有明确上限，不出现 100 次逐条丢消息的重试。
- provider 已明确报超限时，允许一次有界恢复；恢复次数按 Turn 计数，耗尽后给出可读的 `context-exhausted`。
- 信息损失可见：摘要省略、当前请求截断都写入 checkpoint 或请求提示，不静默越过。

非目标（本次不做）：

- 不引入第二套 tokenizer；继续使用现有保守估算。
- 不改 IPC / 远程协议 / renderer；不新增用户可配置项。
- 不做 durable 压缩任务或后台重试；压缩仍是当前 Turn 内的同步步骤。
- 不解决“单步并行工具调用数量”本身的上限；只给单次工具输入加边界（P2），并把它列为残留风险。

## 最终策略

把上下文准备收敛成一条主链路和两个安全网：

```text
每次模型请求前（Step 入口，唯一一次）
  → 领域构建原始请求（含本轮 pending images）
  → 投影为模型工具集（modelToolSet）
  → 应用已清理工具结果
  → 达到 pruneAt：清理旧工具结果
  → 达到 compactAt：摘要压缩（摘要输入有预算、输出有上限）
  → 重建 + 按 postCompactTarget 清理与裁剪
  → 仍 ≥ inputLimit：当前回合降级（丢交换单元 → 截断文本）
  → assertWithinLimit：仍不可发送则 ContextLimitExceededError
  → 发送；发送前不再追加/修改任何 message 或 tool

provider 报超限（recover）
  → 若本 Turn 还有恢复额度：强制压缩（可越过熔断）
  → 压缩成功，或裁剪确实减少了 token：重跑该 Step
  → 没有减少：不再重试，落 context-exhausted
  → 额度耗尽后再超限：直接 context-exhausted
```
关键原则：

1. **触发点必须低于硬上限**，压缩失败时仍有一个可发送的请求。
2. **摘要输入先本地裁剪，provider 超限只做兜底**；兜底最多重试 2 次。
3. **恢复的判据是“请求确实变小了”**，不是“压缩成功”这个单一状态。
4. **信息损失必须可见**：省略数、截断标记进入 checkpoint / system 提示。
5. **每个 Step 只有一个最后的预算闸门**：闸门之后到 `stream` 之间不允许再追加 message、image 或 tool；`assertWithinLimit` 是发送前的最后断言。

## 预算与阈值（最终值）

`ContextBudgetPolicy` 不新增用户配置；预算全部用输入 token 表达。厂商声明的总容量只换算一次，之后不再参与任何判定：

```ts
maxInputTokens     = modelCapacityTokens - maxOutputTokens
inputLimit         = maxInputTokens - safetyTokens - fixedOverheadTokens
compactAt          = floor(inputLimit * 0.9)
retainedUserTokens = clamp(floor(inputLimit * 0.10), 512, 20_000)
summaryMaxTokens   = clamp(floor(4_000 * min(1, modelCapacityTokens / 256_000)), 1_000, 4_000)
postCompactTarget  = max(floor(modelCapacityTokens * 16 / 256_000),
                         retainedUserTokens + summaryMaxTokens + 1)
```

命名约定：端点上的 `contextWindow` 只是厂商声明的总容量，进入 Agent 预算层后统一叫 `modelCapacityTokens`，并且只在 `contextBudgetPolicyForModel` 里使用一次；`ContextBudgetPolicy` / `ResolvedContextBudget` 的字段全部是 `maxInputTokens`、`inputLimit`、`compactAt` 这类输入侧数值。没有 `compactionBuffer`。持久化与展示用的 `ContextUsage.contextWindow` 仍是总容量，只驱动进度条，不参与任何判定。

为什么所有闸门都按 `inputLimit` 而不是总容量：

- 总容量是输入和输出共享的。256k 容量允许 20k 输出，就不能再让输入占满 256k。
- `inputLimit = 216k` 是“输入最多能占多少”；`compactAt = 194.4k` 是“提前多久开始压缩”。
- 如果按总容量算闸门（例如 256k 才拦），请求会在输入接近 256k 时被放行，输出没有空间，provider 必然报超限；本地也失去了压缩失败的中间状态。
- 所以：总容量只用来派生一次预算；**唯一允许/拒绝请求的硬线是 `inputLimit`**；`compactAt` 只是提前触发的软线。

`resolveContextBudget` 新增校验：

- `pruneAt < compactAt < inputLimit`
- `retainedUserTokens + summaryMaxTokens < inputLimit`

任一不满足时抛明确配置错误，不再让后续路径在运行时才失败。

派生结果：

| 模型总容量 | inputLimit | compactAt | pruneAt | retained | summary | postCompact |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 256k | 216,000 | 194,400 | 172,000 | 20,000 | 4,000 | 24,001 |
| 128k | 108,000 | 97,200 | 86,000 | 10,800 | 2,000 | 12,801 |
| 32k | 27,000 | 24,300 | 21,500 | 2,700 | 1,000 | 3,701 |
| 8k | 6,750 | 6,075 | 5,375 | 675 | 1,000 | 1,676 |

`compactAt` 提前的代价是更早触发摘要、更早损失细节；换来压缩失败时仍有 `inputLimit - compactAt` 的可发送空间（256k 容量下约 21.6k token）。8k 容量只剩约 675 token 余量，属于“可运行但不推荐”的下限；不承诺 4k 级容量。

## 决策清单

### D0：每个 Step 只有一个最后的预算闸门

- 决定：把 pending images 的注入提前到 `prepareModelRequest` 闭包内，`modelToolSet` 也在进入预算层前完成投影；`ContextPreparation` 看到的就是最终 `stream` 要发的 `system + messages + tools`。
- `ProviderStepRunner` 增加**必需**的 `requestGate`：conversation/coding 传 `ContextPreparation`（压缩 + 裁剪 + 断言）；未显式传入时按端点总容量创建 `RequestBudgetGate`（只断言，不压缩、不裁剪；answer-only 等一次性请求走这条）。`stream` 前调用 `requestGate.assertWithinLimit(modelRequest)`；仍 `>= inputLimit` 就抛 `ContextLimitExceededError`，禁止发送。
- 允许的例外：`modelToolSet` 只移除 `execute`，估算不读取它，属于 token 中性投影；provider transport 的内部重试重发同一份请求，不重新组装上下文。
- 理由：当前 `providerStepRunner` 在 `prepare` 返回后才追加 pending images，这部分内容没有经过预算和裁剪；不修掉它，“每个请求严格拦截”就是假的。
- 替代方案：只在 `prepare` 里估算，不做发送前断言。舍弃原因：未来任何一处“prepare 后再拼一点东西”都会重新打开缺口，而断言成本远低于一次超限请求。
- 影响：`providerStepRunner.ts`、`stepContextManager.ts`（新增 `assertWithinLimit` 端口）、`preparation.ts`、`requestGate.ts`、相关 Step 测试。

### D1：触发点与硬上限解耦

- 决定：删除 `compactionBuffer`；`ContextBudgetPolicy` 用输入 token 直接声明 `compactAt`，`contextBudgetPolicyForModel` 按 `floor(inputLimit * 0.9)` 设置默认值。自定义策略可显式给值，但必须 `< inputLimit`。
- 理由：压缩失败后必须有一个低于硬上限的请求可以发；否则熔断、摘要失败、估算偏高都会直接变成整轮失败。
- 替代方案：保留并调大 `compactionBuffer`。舍弃原因：它恰好等于 `maxOutputTokens + safetyTokens + fixedOverheadTokens`，与 `inputLimit` 同源，默认策略下必然算出相等；比例项才是显式约束，也避免“按总容量算”的歧义。
- 影响：`budget.ts`、`budget.test.ts`、所有手写 policy 的测试；`pruneAt` 必须继续低于新的 `compactAt`。

### D2：保留用户消息预算随窗口缩放

- 决定：删除固定 `RETAINED_USER_MESSAGE_TOKEN_BUDGET = 20_000`，改为 `retainedUserTokens(inputLimit)`，作为 `decideCompaction` 的显式参数传入。
- 理由：32k 容量下 20k 保留前缀 + 4k 摘要会占掉几乎全部输入预算，`trim` 又禁止裁掉受保护前缀，必然抛错。
- 替代方案：保留固定值但在小容量模型禁用保留用户消息。舍弃原因：行为随容量突变，且长工具循环没有新用户消息时原始任务会从投影消失。
- 影响：`plan.ts`、`plan.test.ts`、`compact.ts` 的入参、`preparation.ts` 传参。

### D3：摘要输入先本地裁剪

- 决定：新增 `compaction/summaryInput.ts`，按“从新到旧”选择可放入预算的连续消息块：
  1. 计算 prompt 固定开销（用空 transcript 构建一次）；
  2. `transcriptBudget = summaryInputLimit - promptOverhead`；
  3. 从最新消息向前累加渲染块，放不下就停止；剩余更旧消息计入 `omittedMessages`；
  4. 最新一块本身超预算时，按 token 截断该块并追加 `[摘要输入因长度限制已截断]`，记录 `truncatedNewest = true`。
- 摘要输入上限：`summaryInputLimit = inputLimit`（保守复用主请求预算；摘要输出另有 `maxOutputTokens`）。
- provider 仍报超限时：最多重试 `SUMMARY_INPUT_RETRIES = 2` 次，每次把 transcript 预算降到 70%；仍失败才抛错。
- 理由：把“逐条丢消息 + 每次一次 provider 往返”改成一次本地选择 + 有界兜底；最新消息不再是无解的死角。
- 替代方案：只把 `dropOldestSummaryMessage` 改成按回合丢。舍弃原因：仍要 provider 报错才知道超限，且最新消息仍无法处理。
- 影响：`compaction/transcript.ts` 暴露渲染块；`compact.ts` 改用新模块；`compact.test.ts` 增加输入预算、截断、重试上限用例。

### D4：摘要输出显式限长

- 决定：`SummaryGeneratorInput` 增加 `maxOutputTokens: number`；`compactContext` 在摘要与缩短两次调用都传入 `summaryMaxTokens`；`sessionAssembly → runtime.generateText → generateModelText → generateTextSdk` 全链路透传。
- 理由：现在模型可以先产出超长摘要，再触发一次缩短请求，最后才确定性截断；平白多一次调用与延迟。
- 替代方案：只保留 `enforceSummaryBudget`。舍弃原因：它只能事后补救，不能阻止超长输出。
- 影响：`compact.ts`、`compactor.ts`、`runtime.ts`、`modelTransport.ts`、`sessionAssembly.ts`、相关测试。

### D5：恢复判据改为“请求确实变小”

- 决定：`recoverRequest` 返回 `ContextModelRequest | undefined`，语义改为“重跑这个 Step 是否可能取得进展”：

```ts
const before = estimateContextRequestTokens(request.modelRequest);
const prepared = await this.prepare({
  ...request,
  forceCompact: true,
  reason: "provider-overflow",
  bypassFailureBreaker: true,
});
const after = estimateContextRequestTokens(prepared.request);
return prepared.compaction.status === "compacted" || after < before
  ? prepared.request
  : undefined;
```

- 理由：压缩失败但裁剪成功时，`prepare` 已经产出了可发送请求；调用方只需要知道“重跑有意义”。没有再缩小就重跑只会重复失败。
- 没有进展时：`providerStepRunner` 不再把原始 provider 错误直接落成 `model-error`，而是返回 `failureReason: "context-exhausted"` 与可读错误文本（“上下文超限，自动压缩未能缩小请求”），避免用户看到无线索的供应商原文。
- 状态一致性：`prepare` 仍会写 pruning 水印与 usage；非压缩路径的 usage 保留上一次值，`stage` 在 Turn 失败时丢弃。因此“写了状态但请求没发”不会留下错误的展示用量；pruning 水印是可重放的确定性结果。
- 替代方案：让 `recoverRequest` 直接返回并发送裁剪后的请求。舍弃原因：StepRunner 的职责是“丢弃本次尝试并重跑 Step”，直接注入请求会绕过领域重建与事件投影。
- 影响：`preparation.ts`、`providerStepRunner.ts`、`preparation.test.ts`。

### D6：provider 超限允许一次越过熔断

- 决定：`recoverRequest` 传 `bypassFailureBreaker: true`。阈值触发的自动压缩仍受熔断约束；只有“provider 已明确报超限”这一外部证据可以越过。
- 理由：熔断本意是避免连续烧钱失败；“provider 报超限”与“本地估算到阈值”不是同一个信号。叠加 D7 的每 Turn 上限后，越过次数有界。
- 替代方案：新增独立的 provider-overflow 熔断计数器。舍弃原因：每 Turn 最多一次已经足够，新增持久化状态只会扩大恢复语义。
- 影响：`preparation.ts`、`compactor.ts` 的注释与测试（手动压缩的绕过语义不变）。

### D7：每 Turn 最多一次超限恢复

- 决定：`turnExecutor` 维护 `contextRecoveries`；`StepStart` 增加 `allowContextRecovery?: boolean`，只有 `contextRecoveries < 1` 时为 `true`。`turnExecutor` 收到 `continuation === "context-recovered"` 时 `contextRecoveries += 1` 并进入下一 Step。`providerStepRunner` 在“不允许恢复且仍超限”或“恢复没有进展”时返回 `failureReason: "context-exhausted"`，`StepExecutor` 对 `ContextLimitExceededError` 同样映射为该原因。
- 理由：恢复次数属于 Turn 的 step 循环，不属于 `RunRegistry`（后者只登记取消，不持久化）。显式上限让最坏成本可计算。
- 替代方案：继续依赖 `MAX_TOOL_STEPS = 20` 间接限制。舍弃原因：20 次摘要请求的代价不可接受，且用户看到的只是最终失败。
- 影响：`contracts.ts`（`StepStart` 增加 `allowContextRecovery`；`StepRunnerResult`、`StepResult` 增加可选 `failureReason`）、`turnExecutor.ts`（计数与终态映射）、`providerStepRunner.ts`（消费许可）、`stepExecutor.ts`（异常映射）、`turnExecutor.test.ts`。`allowContextRecovery` 缺省视为允许，避免未接线的领域 StepRunner 被误伤。

### D8：当前回合降级

- 决定：`trimContextRequest` 在丢完旧回合后，按以下顺序处理当前回合：
  1. 保留当前回合的起始 user 消息；
  2. 把后续消息切成“交换单元”：assistant 消息 + 紧随其后的 `tool` 消息为一组；从最旧一组开始丢；必要时可以丢到零组，只剩当前 user 消息；
  3. 仍超限时，按 token 从大到小截断剩余消息的文本载荷（user/assistant 文本、`tool-result.output.value`），每次截断都带 `[内容因上下文上限被截断]`；
  4. 仍超限才抛 `ContextLimitExceededError`。
- 优先丢交换单元而不是截断 user 文本：丢失模型自己的旧动作比丢失用户意图更可恢复；两者都发生时有 system 提示。
- 不截断 `tool-call.input`：它是 JSON 结构，截断会破坏 schema；必要时整组丢弃。
- 发生任何丢弃或截断时，在请求 system 末尾追加 `[上下文超限：已省略或截断部分较早内容；不要重复已执行的写文件、命令等有副作用操作，需要时先做只读验证。]`。用 system 而不是插入 synthetic user 消息，避免连续 user 消息在部分 provider 上的角色约束。
- 理由：这是“最新一条消息本身超限”的唯一确定性出口；也覆盖用户粘贴超大文本、单次工具调用输入过大。
- 替代方案：直接拒绝当前回合。舍弃原因：用户无法继续，且错误不可操作。
- 影响：`trim.ts`、`trim.test.ts`；`preparation.ts` 的压缩失败分支自动受益。

### D9：摘要省略写入 checkpoint

- 决定：`ContextCheckpoint` 增加可选 `omittedMessages?: number` 与 `summaryInputTruncated?: boolean`；`compactContext` 从 D3 的结果写入；`projection.ts` 的摘要正文追加省略提示；`sessionRecord.ts` 的 `checkpointSchema` 增加对应可选字段。
- 理由：`throughMessageId` 覆盖整个计划区间，但被 `omittedMessages` 丢掉的最旧消息从未进入摘要；没有持久化标记时信息损失不可见，模型只能依赖 prompt 里一句易被忽略的指令。
- 计数语义：`checkpoint.messageCount` 仍是边界覆盖的累计消息数；`compaction-finished` / 状态里的 `summarizedMessages` 改为**实际进入摘要输入**的消息数（计划数减去 `omittedMessages`），不再把被丢消息算作已摘要。
- 替代方案：把边界回退到实际进入摘要的最后一条。舍弃原因：下次压缩会重复摘要这部分，且 `retainedUserMessages` / 展示边界会抖动。
- 影响：`contextCheckpoint.ts`、`compact.ts`、`projection.ts`、`sessionRecord.ts`、`sessionRecord.test.ts`、`projection.test.ts`。

### D10：工具输入与用户文本的边界

- 决定（P2，独立提交）：在工具执行入口加 `TOOL_INPUT_MAX_CHARS = 64 * 1024` 的统一字符上限（对所有工具输入 JSON 估算），超限直接返回失败结果：“工具输入过大，请拆分为更小的调用”。`edit` 的大文件修改因此需要分段提交。
- 理由：`edit` 的 schema 允许 `old_string` / `new_string` 各 1 MiB；1 MiB ASCII 约 250k token，单次调用就能超过 256k 窗口。工具结果有界不等于工具输入有界。
- 替代方案：缩小 `EDIT_FILE_MAX_BYTES`。舍弃原因：它同时约束读取与写入文件的大小，会把“编辑大文件”整类能力砍掉；限制模型提供的 patch 更准确。
- 残余：单步并行工具调用数量仍无上限，N 个 64k 输入仍可能超限；由 D8 的当前回合降级兜底，后续再评估每步调用数上限。
- 影响：`core/tool/executor/executeToolCall.ts` 或 `providerStepRunner` 的调用前校验、工具描述、测试。

## 模块边界

- `core/context/budget.ts` 只计算预算与阈值，不读 store、不调用模型、不定义降级行为。
- `core/context/trim.ts` 只做确定性裁剪，输入 `ContextModelRequest`，输出同一形状；不判断压缩是否成功，不写状态。
- `core/context/compaction/*` 持有“选哪些消息、摘要输入如何裁剪、checkpoint 如何写”的决策；不读 transcript 之外的 store 状态，不发送主请求。
- `core/context/preparation.ts` 是唯一编排入口：清理 → 压缩 → 重建 → 裁剪 → 状态写入；`recoverRequest` 只回答“重跑是否有进展”，不直接发送请求；`assertWithinLimit` 是发送前的纯校验，不再改写请求。
- `core/agent/providerStepRunner.ts` 负责把本轮 pending images 与模型工具集在预算层之前组装进请求；预算层之后只允许 token 中性的 SDK 投影，并在 `stream` 前做最后断言。
- `core/session/turnExecutor.ts` 持有每 Turn 的恢复次数；`core/agent/providerStepRunner.ts` 只消费 `StepStart.allowContextRecovery`，不自己决定次数。
- `core/transcript/*` 只持久化 checkpoint 与投影；省略标记是事实字段，不是 UI 文案推演。
- 不把恢复次数放进 `RunRegistry`（它只登记取消，不持久化），也不把压缩策略下沉到 `worker` 线协议或 desktop。

## 曾考虑的替代方案

- **只调大 `compactionBuffer`：** 能让 `compactAt < inputLimit`，但该字段与 `maxOutput + safety + fixed` 同源，默认策略下仍可能算出相等；且无法表达“触发点是输入上限的比例”。舍弃，改用显式比例项。
- **只修改 `dropOldestSummaryMessage` 的粒度：** 能减少 provider 往返，但摘要输入仍无预算，最新消息仍无法处理；仍要靠 provider 报错来驱动。舍弃，改为本地预裁剪 + 有界兜底。
- **`recoverRequest` 直接返回并发送裁剪后的请求：** 能绕过“算出来又丢掉”，但会绕过 Step 的领域重建、事件投影与工具调用一致性。舍弃，改为“有进展则重跑 Step”。
- **恢复次数挂在 `RunRegistry`：** 实现简单，但 run 不持久化、不跨客户端，Turn 结束即丢。舍弃，放在 `turnExecutor` 的 step 循环。
- **压缩失败时永远丢弃旧回合继续：** 能让本轮不失败，但会静默丢掉大量上下文且不写 checkpoint。舍弃，要求摘要省略与截断必须有标记。
- **缩小 `EDIT_FILE_MAX_BYTES`：** 能限制工具输入，但会同时砍掉读取/编辑大文件的能力。舍弃，改为限制模型提供的 patch 输入（P2）。

## 失败路径矩阵

| 场景 | 行为 | 用户可见 |
| --- | --- | --- |
| 达到 `compactAt`，压缩成功 | 重建 + 清理 + 裁剪到 `postCompactTarget` | usage 为 `compaction`，会话继续 |
| 达到 `compactAt`，压缩失败但裁剪成功 | 发送裁剪后的请求；不再尝试压缩直到下个 Turn 的阈值 | 带上下文省略提示的正常回答 |
| 压缩失败且无法再裁剪 | `ContextLimitExceededError`，本轮失败 | 明确错误：估算 / 上限 / 建议 |
| 摘要输入超限 | 本地丢最旧消息；最多 2 次 provider 兜底 | 摘要 + 省略标记，不长时间卡住 |
| 最新消息本身超限 | 截断当前消息文本或丢当前回合交换单元 | 请求内截断标记 |
| provider 报超限，本 Turn 未恢复过 | 强制压缩（可越过熔断）；有进展则重跑 Step | 一次自动恢复 |
| provider 再报超限，本 Turn 已恢复过 | 不再恢复 | `context-exhausted` 终态 |
| 熔断打开，阈值触发 | 跳过压缩，走裁剪 | 裁剪后的请求或明确失败 |
| 手动 `/compact` | 仍强制、仍可越过熔断 | 与现在一致 |

## 实施顺序

每个步骤单独可编译、可测试；P0 全部完成后才把本 Note 转为 implemented，并拆出两篇实施记录（超限恢复、压缩预算）。

进度：P0-0、P0-1 已完成；P0-2 至 P0-4 未开始。

### P0-0 每个 Step 的最终请求闸门

- 改 `providerStepRunner.ts`：pending images 与 `modelToolSet` 在预算层之前进入请求；`stream` 前调用 `requestGate.assertWithinLimit`。
- 改 `stepContextManager.ts` / `preparation.ts`：暴露 `assertWithinLimit`；未显式传 `requestGate` 的宿主（answer-only）自动使用只断言不裁剪的 `RequestBudgetGate`。
- 测试：pending images 单独把请求推过 `inputLimit` 时不调用 `stream` 并抛 `ContextLimitExceededError`（P0-4 再映射为 `context-exhausted`）；图片在预算层之前进入请求；`prepare` 后不再修改 messages/tools。

### P0-1 预算与触发点

- 改 `budget.ts`：删除 `compactionBuffer`，`ContextBudgetPolicy` 改用 `maxInputTokens` + 显式 `compactAt`；`contextBudgetPolicyForModel` 只在这里把厂商总容量换算成输入侧预算。（已完成）
- 改 `budget.ts`：保留预算、摘要预算、`postCompactTarget`、校验；新增 `DEFAULT_TOOL_OUTPUT_TARGET_TOKENS`，让工具输出预算不再被 `postCompactTarget` 连带放大。（已完成）
- 改 `plan.ts`：`retainedUserTokenBudget` 参数化。（已完成）
- 改 `preparation.ts`：向 compactor 传 `retainedUserTokens`、`summaryInputTokens`。（`retainedUserTokens` 已传；`summaryInputTokens` 属 P0-3）
- 测试：`budget.test.ts`、`plan.test.ts`、`preparation.test.ts` 的预算断言。

### P0-2 当前回合降级

- 改 `trim.ts`：交换单元丢弃、文本截断、system 提示。
- 测试：`trim.test.ts`（保留 tool-call/tool-result 配对、只保留最后一组、当前 user 消息截断、无解时抛错）。

### P0-3 摘要输入预算与输出上限

- 新增 `compaction/summaryInput.ts`；改 `transcript.ts` 暴露渲染块。
- 改 `compact.ts`：使用预算化输入、2 次兜底、`maxOutputTokens`。
- 改 `compactor.ts` / `runtime.ts` / `modelTransport.ts` / `sessionAssembly.ts`：透传输出上限。
- 改 checkpoint 字段与持久化 / 投影。
- 测试：`compact.test.ts`、`transcript.test.ts`、`sessionRecord.test.ts`、`projection.test.ts`。

### P0-4 恢复语义、熔断与每 Turn 上限

- 改 `preparation.ts`：D5/D6。
- 改 `contracts.ts` / `stepExecutor.ts` / `turnExecutor.ts` / `providerStepRunner.ts`：D7 与 `failureReason`。
- 测试：`preparation.test.ts` 增加“压缩失败但裁剪成功”“没有变小返回 undefined”“熔断打开仍恢复一次”；`turnExecutor.test.ts` 增加恢复上限与 `context-exhausted`。

### P2 工具输入边界

- 改工具执行入口与工具描述；测试超限输入返回可操作的失败结果。
- 评估是否追加“每步工具调用数上限”，不在本次承诺。

## 验收标准

可观察结果：

- 长会话在到达硬上限之前触发一次压缩，成功后 usage 为 `compaction`。
- provider 超限后最多自动恢复一次；第二次超限得到 `context-exhausted`，错误文本包含估算与上限。
- 最新消息本身超限时，请求内出现截断标记，或给出明确错误，不再静默失败。
- 摘要省略的最旧消息数与截断状态出现在 checkpoint 与摘要提示中。

自动化验证：

- `pnpm verify` 全绿；`apps/agent` 全量测试通过。
- 每次 `stream` 调用前的请求都经过 `assertWithinLimit`；pending images、tools、system、messages 都在闸门内；测试覆盖“仅图片导致超限”与“prepare 后不再修改请求”。
- `budget.test.ts`：8k/32k/128k/256k 均满足 `pruneAt < compactAt < inputLimit`、`retained + summary < inputLimit`；`compactAt` 只由 `inputLimit` 派生。
- `trim.test.ts`：当前回合保留起始 user 消息；交换单元可丢到零组或只剩最后一组；tool-call/tool-result 不拆散；文本截断后估算低于目标；无解时错误包含估算与上限。
- `compact.test.ts`：摘要输入选择从新到旧；最旧消息计入 `omittedMessages`；`summarizedMessages` 等于实际进入摘要的消息数；最新块超限被截断；provider 超限最多 2 次兜底；`maxOutputTokens` 出现在两次生成调用。
- `preparation.test.ts`：压缩失败但裁剪成功时 `recoverRequest` 返回请求；没有变小返回 `undefined`；熔断打开时 provider-overflow 仍尝试一次；手动压缩语义不变。
- `turnExecutor.test.ts`：本 Turn 第二次超限不再恢复，终态为 `context-exhausted`，错误文本可读。
- 持久化：新 checkpoint 字段 round-trip；旧记录（无字段）可读。

端到端（本地假 provider，CI 可跑）：

- 用 `node:http` 起一个 OpenAI 兼容服务，按请求体估算 token，超过配置窗口返回 provider 风格的 400 超限错误。
- 驱动 coding/conversation 会话：读取大文件 → 多轮工具调用 → 小窗口触发压缩 → 摘要请求 → 重试 → 正常收尾。
- 断言：摘要请求 ≤ `summaryInputLimit`；恢复后的请求 token 严格小于失败请求；每个 Turn 最多一次恢复；无重复副作用。

需要的实机验证（手动，不需真的塞满窗口）：

- 本地起一个转发代理，指向真实 provider；代理把“允许的窗口”设成 32k/48k，并按请求体 token 估算拒绝超限请求，返回与真实 provider 同形的错误文案。
- CLI 用 `ANSWRA_AI_BASE_URL` 指到代理；执行“读 200KB 文件 + 20 个工具步 + 粘贴 100KB 文本”的脚本。
- 检查：代理日志中压缩摘要请求、恢复后请求、最终请求的 token 都低于设定窗口；会话正常完成；第二次强制超限得到 `context-exhausted`。
- 这样验证的是完整链路（AI SDK、错误识别、压缩、重试），而不是依赖真实模型窗口被塞满。

## 风险

- 压缩更早发生：长会话会多一次摘要、更早损失细节。这是为了避免整轮失败必须付的成本。
- token 估算仍保守但不精确；provider 仍可能在估算之下报超限。D3 的 2 次兜底与 D7 的一次恢复是最后防线，不能承诺 100% 自动恢复。
- 8k 级容量余量很小；4k 级容量不在支持范围。
- 单步并行工具调用数量没有上限；D10 只约束单次输入大小，N 次调用仍可能超限，由当前回合降级兜底。
- 图片按 2k token 估算，大量图片仍可能压爆；本次不引入图片丢弃策略，保留为后续项。
- `postCompactTarget` 是软目标：受保护前缀（保留用户消息 + 摘要）可能使它无法达到；验收标准是最终请求 `< inputLimit`，不是一定达到目标。

## 需要评审确认的点

1. 触发比例取 0.9 是否可接受？更早（0.85）更安全但摘要更频繁。
2. 每 Turn 只恢复 1 次是否足够？工具循环密集的 Turn 可能需要在同一 Turn 内恢复 2 次。
3. 当前回合降级允许丢弃中间交换单元，是否接受模型看不到自己刚拿到的旧工具结果（带提示）？
4. 摘要输入上限直接复用 `inputLimit`（不为摘要输出单独放宽）是否接受？
5. P2 的 `TOOL_INPUT_MAX_CHARS = 64k` 是否会误伤大文件创建/整体替换？需要产品确认可接受的单次 patch 上限。
