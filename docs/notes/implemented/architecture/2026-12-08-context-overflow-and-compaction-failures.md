# Note：上下文超限与压缩的收敛实施方案

状态：已实施

> 状态说明：P0-0 至 P0-4 与输出截断终态已实施；经复核，P2 按工具设输入上限的方案已否决。

> 本文把此前的问题清单与候选方向收敛为**一套可实施、可验收的方案**。工具侧的单次结果预算已单独成文并实施：[单次工具输出的统一字节预算](./2026-12-08-tool-output-budget.md)。本文不重复工具结果预算。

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
9. 工具调用输入（尤其 `edit` 的 `old_string`/`new_string`）曾被误认为需要单独设输入上限；复核后确认它属于模型输出轴，由 provider 输出上限约束，不是输入预算的一部分。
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
- provider 已明确报超限时，允许一次有界恢复：每个请求最多恢复一次，恢复必须让请求确实变小；再超限才给出可读的 `context-exhausted`。
- 信息损失可见：摘要省略、当前请求截断都写入 checkpoint 或请求提示，不静默越过。

非目标（本次不做）：

- 不引入第二套 tokenizer；继续使用现有保守估算。
- 不改 IPC / 远程协议 / renderer；不新增用户可配置项。
- 不做 durable 压缩任务或后台重试；压缩仍是当前 Turn 内的同步步骤。
- 不解决“单步并行工具调用数量”本身的上限；也不为任何工具单独设输入上限——工具输入属于模型输出轴，由 provider 输出上限约束，截断按 D11 处理。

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
  → 仍 ≥ inputLimit：确定性降级（清工具结果 → 丢旧回合 → 丢交换单元 → 截断文本）
  → assertWithinLimit：仍不可发送则 ContextLimitExceededError
  → 发送；发送前不再追加/修改任何 message 或 tool

provider 报超限（recover）
  → 强制压缩（可越过熔断），每个请求最多一次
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
maxInputTokens     = modelCapacityTokens - outputReserveTokens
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

## 决定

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
- 替代方案：保留并调大 `compactionBuffer`。舍弃原因：它恰好等于 `outputReserveTokens + safetyTokens + fixedOverheadTokens`，与 `inputLimit` 同源，默认策略下必然算出相等；比例项才是显式约束，也避免“按总容量算”的歧义。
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
- 理由：熔断本意是避免连续烧钱失败；“provider 报超限”与“本地估算到阈值”不是同一个信号。结合 D7 的“每个请求最多一次且必须变小”，越过次数有界。
- 替代方案：新增独立的 provider-overflow 熔断计数器。舍弃原因：每个请求最多一次且必须变小已经足够，新增持久化状态只会扩大恢复语义。
- 影响：`preparation.ts`、`compactor.ts` 的注释与测试（手动压缩的绕过语义不变）。

### D7：每个请求最多一次超限恢复

- 决定：不引入 Turn 级恢复计数。`ProviderStepRunner` 对一次 provider 明确超限最多调用一次 `recover`；只有 D5 判定“已完成压缩或请求确实变小”才通过 `continuation` 进入下一 Step。没有进展时立即返回 `failureReason: "context-exhausted"` 与可读错误文本。下一 Step 是新的模型请求，重新走完整预算闸门。
- 理由：要限制的是“同一个请求被拒绝后重试几次”，不是“每 Turn 压缩几次”。恢复前必须证明请求变小，保证不会重复同一份超限请求；每个新请求仍有独立的一次机会。
- 替代方案：每 Turn 固定 1 次恢复。舍弃原因：同一 Turn 的长工具循环会产生多个不同请求，按 Turn 计数会让后续请求在遇到 provider 估算偏差时直接失败。另一替代：无上限重试。舍弃原因：provider 端错误可能重复，必须先证明请求变小。
- 影响：`preparation.ts`（D5/D6）、`providerStepRunner.ts`、`contracts.ts`（`StepFailureReason`）、`turnExecutor.ts`（终态映射）、`providerStepRunner.test.ts`、`turnExecutor.test.ts`、`preparation.test.ts`。

### D8：确定性降级顺序

- 决定：`trimContextRequest` 按以下顺序降级，每一步都只在仍超目标时继续：
  1. 清空工具结果文本：按 token 从大到小把 `tool-result.output.value` 换成 `[旧工具结果已清理]`，消息骨架与 tool-call 配对保持不变；
  2. 丢完整旧回合；
  3. 当前回合按交换单元丢弃：assistant 消息 + 紧随其后的 `tool` 消息为一组；从最旧一组开始丢；必要时可以丢到零组，只剩当前 user 消息；
  4. 仍超限时，按 token 从大到小截断剩余文本载荷（user/assistant 文本），每次截断都带 `[内容因上下文上限被截断]`；
  5. 仍超限才抛 `ContextLimitExceededError`。
- 工具结果最先清：它是唯一可被模型重新获取的载荷，清空不删消息、不破坏 `tool-call` / `tool-result` 配对，也不需要额外调用；provider 超限恰说明本地估算偏低、清理阈值可能没触发，这一步让超限路径与正常路径共用同一出口。
- 优先丢交换单元而不是截断 user 文本：丢失模型自己的旧动作比丢失用户意图更可恢复；两者都发生时有 system 提示。
- 不截断 `tool-call.input`：它是 JSON 结构，截断会破坏 schema；必要时整组丢弃。
- 发生任何丢弃或截断时，在请求 system 末尾追加 `[上下文超限：已省略或截断较早内容；勿重复写文件、命令等有副作用操作。]`。用 system 而不是插入 synthetic user 消息，避免连续 user 消息在部分 provider 上的角色约束。
- 理由：这是“最新一条消息本身超限”的唯一确定性出口；也覆盖用户粘贴超大文本、单次工具调用输入过大。先清工具结果能让大多数超限请求在不丢任何消息的情况下继续。
- 替代方案：直接拒绝当前回合。舍弃原因：用户无法继续，且错误不可操作。另一替代：超限时先做一次强制 prune 再压缩。舍弃原因：摘要输入会看到被清空的工具结果而降低摘要质量，且会多一次模型调用；清理放在 `trim` 内、只在确定要降级时执行更简单。
- 影响：`trim.ts`、`trim.test.ts`；`preparation.ts` 的压缩失败分支与 provider 超限分支自动受益。

### D9：摘要省略写入 checkpoint

- 决定：`ContextCheckpoint` 增加可选 `omittedMessages?: number` 与 `summaryInputTruncated?: boolean`；`compactContext` 从 D3 的结果写入；`projection.ts` 的摘要正文追加省略提示；`sessionRecord.ts` 的 `checkpointSchema` 增加对应可选字段。
- 理由：`throughMessageId` 覆盖整个计划区间，但被 `omittedMessages` 丢掉的最旧消息从未进入摘要；没有持久化标记时信息损失不可见，模型只能依赖 prompt 里一句易被忽略的指令。
- 计数语义：`checkpoint.messageCount` 仍是边界覆盖的累计消息数；`compaction-finished` / 状态里的 `summarizedMessages` 改为**实际进入摘要输入**的消息数（计划数减去 `omittedMessages`），不再把被丢消息算作已摘要。
- 替代方案：把边界回退到实际进入摘要的最后一条。舍弃原因：下次压缩会重复摘要这部分，且 `retainedUserMessages` / 展示边界会抖动。
- 影响：`contextCheckpoint.ts`、`compact.ts`、`projection.ts`、`sessionRecord.ts`、`sessionRecord.test.ts`、`projection.test.ts`。

### D10：上下文收敛的三条轴，工具不参与压缩

- 决定：不设任何按工具或按 patch 的输入字符上限。上下文收敛固定为三条轴，每条只有一个 owner：
  1. 输入预算：`core/context/*`，只看整条消息列表能否放进 `inputLimit`；
  2. 工具结果：`core/tool/executor/executeToolCall` + `outputBound`，统一按字节裁剪，所有工具一视同仁；
  3. 模型输出：`core/agent/providerStepRunner` → `core/session/turnExecutor`，只在一个地方把 `finishReason` 翻译成终态。
- 理由：工具调用的参数由模型生成，属于输出 token；超过输出上限时会被截断，而不是进入输入预算。把工具输入接进压缩/预算，会让单个工具反过来影响全局策略。codex 没有 patch 上限，claude-code 也没有按工具设输入上限，二者都只保留上述三条轴。
- `EDIT_FILE_MAX_BYTES` 仍保留，但它只是文件读写安全上限，不参与任何预算或压缩判定。
- 替代方案：`TOOL_INPUT_MAX_CHARS = 64k`（原 P2）。舍弃原因：20k 输出预留下，64k ASCII 字符约在可生成边缘，中文又远达不到；它既不是输出闸门也不是输入闸门，还会误伤大 patch。
- 后果：单次 edit 的真实边界是 provider 输出上限；被截断时按 D11 失败，不执行半截调用。
- 影响：无代码改动；原计划的 `executeToolCall` / 工具描述改动取消。

### D11：模型输出截断是终态，不做自动续写

- 决定：`finishReason === "length"` 时本 Step 失败，`failureReason: "output-truncated"`；不执行工具调用，不触发 handoff，错误文本提示拆成更小步骤。每个 Turn 不自动续写。
- 理由：一个输入对应一个结果，没有重试状态机；截断时不执行可能半截的工具调用；已持久化的未完成 tool-call 由 Turn 收口补一条 error 结果，投影仍然成对。codex 同样把 `ResponseIncomplete` 归为 terminal。
- 失败结果仍保留 provider 已上报的 `usage` 与 `requestTokens`：截断的请求真实消耗了 token，不能从 turn-end 与用量锚点里消失。
- 替代方案：claude-code 的 8k→64k escalate + 最多 3 次续写。舍弃原因：那是为交互式 REPL 保持连续工作设计的，需要 override、计数与合成消息第二套状态；本产品 Turn 是显式的，用户回一句“继续”即可。
- 影响：`packages/shared/src/schema/status.ts`、`core/session/{contracts,turnExecutor}.ts`、`core/agent/providerStepRunner.ts`、测试。

### D12：`outputReserveTokens` 只做容量换算

- 决定：`ContextBudgetPolicy` / `ResolvedContextBudget` 的 `maxOutputTokens` 改名为 `outputReserveTokens`，注释明确它只参与 `maxInputTokens = 总容量 - 预留`，不作为请求参数下发。
- 理由：旧注释声称“同时作为每次请求的 maxOutputTokens”，与实现不符，是把输出上限和压缩预算混淆的直接来源。请求级输出上限跟随 provider 默认值，不新增参数，避免推理模型兼容风险。
- 替代方案：流式请求显式下发 `maxOutputTokens`。舍弃原因：会对推理模型的 thinking token 造成不可预期的截断；codex 与 claude-code 也依赖默认值。
- 影响：`core/context/budget.ts` 与三个预算测试文件，无外部消费者。

### D13：输入预算收缩是显式阶段管线，清理可单独关闭

- 决定：`core/context/convergence/` 定义唯一阶段契约（输入、证据、水印推进），默认顺序为 `清理（阈值）→ 压缩 → 清理（压缩后）→ 降级`；`ContextPreparation` 只负责装配管线、在管线前后套用水印并写回状态。
- 可插拔：`ContextPreparationOptions.stages` 可整体替换默认管线；`pruneToolResults` 从默认管线移除两个清理阶段，并同时关闭降级里的工具结果清空；`sessionAssembly` 把同一开关透传给宿主。
- 默认值：`pruneToolResults` 默认 `false`，宿主与库两层都是关闭。清理会改写模型可见上下文，排查压缩问题期间不接受隐式变更；需要恢复清理时由领域显式传 `pruneToolResults: true`。
- 关闭清理的语义：阈值清理与压缩后清理都不执行，降级也不再清空工具结果；降级仍会丢消息与截断正文，超限时仍以 `ContextLimitExceededError` 失败。压缩阶段默认始终保留。
- 理由：压缩出问题时必须能单独关掉清理、观察压缩本身的行为；阶段边界让每个机制的触发条件、目标与证据独立可测，顺序不再散落在调用方的控制流里。
- 替代方案：在 `preparation.ts` 里加布尔开关与 `if` 分支。舍弃原因：双语义布尔与隐式顺序正是之前逻辑混在一起、难以定位压缩问题的根源。
- 后果：管线未包含压缩阶段时，手动压缩返回 `skipped` 且不带公开原因枚举值（公开 `ManualCompactionResult` 的 reason 不扩充，避免远程协议新增枚举）。
- 影响：新增 `convergence/{contract,pipeline,stages}.ts` 与对应测试；`preparation.ts` 改为管线编排；`sessionAssembly.ts` 以 `false` 为默认透传 `pruneToolResults`；`compactor.ts` 的 `ContextCompactionOutcome` 增加内部 `disabled` 跳过原因。

## 模块边界

- `core/context/budget.ts` 只计算预算与阈值，不读 store、不调用模型、不定义降级行为。
- `core/context/trim.ts` 只做确定性裁剪，输入 `ContextModelRequest`，输出同一形状；不判断压缩是否成功，不写状态。
- `core/context/compaction/*` 持有“选哪些消息、摘要输入如何裁剪、checkpoint 如何写”的决策；不读 transcript 之外的 store 状态，不发送主请求。
- `core/context/preparation.ts` 是唯一编排入口：装配阶段管线、在管线前后套用水印、写回用量与清理状态；`recoverRequest` 只回答“重跑是否有进展”，复用 `prepare` 返回的 `finalTokens`，不重复估算；`assertWithinLimit` 是发送前的纯校验，不再改写请求。
- `core/context/convergence/*` 持有输入预算收缩的唯一阶段契约与顺序：`contract.ts` 定义输入、证据与水印推进，`pipeline.ts` 只按数组顺序执行，`stages.ts` 提供清理 / 压缩 / 降级三个工厂；阶段之间只通过 `applied` 证据耦合（例如“压缩后才强制清理”），不共享可变状态。
- `core/agent/providerStepRunner.ts` 负责把本轮 pending images 与模型工具集在预算层之前组装进请求；预算层之后只允许 token 中性的 SDK 投影，并在 `stream` 前做最后断言。
- `core/agent/providerStepRunner.ts` 持有“每个请求最多一次恢复”的边界：只有恢复确实让请求变小才继续；`core/session/turnExecutor.ts` 只消费 `failureReason`，不维护恢复次数。
- `core/transcript/*` 只持久化 checkpoint 与投影；省略标记是事实字段，不是 UI 文案推演。
- 不把恢复次数放进 `RunRegistry`（它只登记取消，不持久化），也不把压缩策略下沉到 `worker` 线协议或 desktop。

## 曾考虑的替代方案

- **只调大 `compactionBuffer`：** 能让 `compactAt < inputLimit`，但该字段与 `maxOutput + safety + fixed` 同源，默认策略下仍可能算出相等；且无法表达“触发点是输入上限的比例”。舍弃，改用显式比例项。
- **只修改 `dropOldestSummaryMessage` 的粒度：** 能减少 provider 往返，但摘要输入仍无预算，最新消息仍无法处理；仍要靠 provider 报错来驱动。舍弃，改为本地预裁剪 + 有界兜底。
- **`recoverRequest` 直接返回并发送裁剪后的请求：** 能绕过“算出来又丢掉”，但会绕过 Step 的领域重建、事件投影与工具调用一致性。舍弃，改为“有进展则重跑 Step”。
- **恢复次数挂在 `RunRegistry` 或 Turn：** 实现简单，但 run 不持久化、跨客户端不一致，且限制的是 Turn 而不是请求。舍弃，改为每个请求最多一次且必须变小。
- **压缩失败时永远丢弃旧回合继续：** 能让本轮不失败，但会静默丢掉大量上下文且不写 checkpoint。舍弃，要求摘要省略与截断必须有标记。
- **缩小 `EDIT_FILE_MAX_BYTES`：** 能限制工具输入，但会同时砍掉读取/编辑大文件的能力。舍弃，且不再用任何按工具的输入上限替代。
- **给工具输入设统一字符上限（`TOOL_INPUT_MAX_CHARS`）：** 想用 64k 字符兜住“巨大 patch”。舍弃原因：工具输入属于模型输出，64k 既可能达不到、也可能因 tokenizer 差异被突破；它挡不住真正的输出截断，还会误伤大 patch。
- **对输出截断做自动续写：** claude-code 用 escalate + 最多 3 次续写保持连续工作。舍弃原因：引入 override、计数与合成消息第二套状态；本产品 Turn 显式，用户可自行继续。

## 失败路径矩阵

| 场景 | 行为 | 用户可见 |
| --- | --- | --- |
| 达到 `compactAt`，压缩成功 | 重建 + 清理 + 裁剪到 `postCompactTarget` | usage 为 `compaction`，会话继续 |
| 达到 `compactAt`，压缩失败但裁剪成功 | 发送裁剪后的请求；不再尝试压缩直到下个 Turn 的阈值 | 带上下文省略提示的正常回答 |
| 压缩失败且无法再裁剪 | `ContextLimitExceededError`，本轮失败 | 明确错误：估算 / 上限 / 建议 |
| 摘要输入超限 | 本地丢最旧消息；最多 2 次 provider 兜底 | 摘要 + 省略标记，不长时间卡住 |
| 最新消息本身超限 | 先清空工具结果，再丢交换单元，最后截断文本 | 请求内清理 / 截断标记 |
| provider 报超限，恢复让请求变小 | 强制压缩（可越过熔断）；重跑 Step | 一次自动恢复 |
| provider 报超限，恢复没有进展 | 不再重试 | `context-exhausted` 终态 |
| 模型输出达到上限 | Step 失败；不执行工具、不交接 | `output-truncated` 终态 + 拆小建议 |
| 截断前已产生完整 tool-call | 不执行；Turn 收口补 error 结果 | 下个请求仍是成对的 tool-call / tool-result |
| 熔断打开，阈值触发 | 跳过压缩，走裁剪 | 裁剪后的请求或明确失败 |
| 手动 `/compact` | 仍强制、仍可越过熔断 | 与现在一致 |

## 实施顺序

每个步骤单独可编译、可测试；P0 全部完成后才把本 Note 转为 implemented，并拆出两篇实施记录（超限恢复、压缩预算）。

进度：P0-0 至 P0-4、输出截断终态、预算字段改名均已完成；P2 按工具设输入上限已否决（见 D10）。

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

### P0-2 确定性降级

- 改 `trim.ts`：先清空工具结果文本，再丢回合、丢交换单元、截断文本，最后 system 提示。（已完成）
- 测试：`trim.test.ts`（工具结果先被清空且配对不变、清空不够才丢回合、保留 tool-call/tool-result 配对、只保留最后一组、当前 user 消息截断、无解时抛错）。

### P0-3 摘要输入预算与输出上限

- 新增 `compaction/summaryInput.ts`；`transcript.ts` 暴露单条消息渲染块。（已完成）
- 改 `compact.ts`：使用预算化输入、2 次兜底、`maxOutputTokens`。（已完成）
- 改 `compactor.ts` / `runtime.ts` / `modelTransport.ts` / `sessionAssembly.ts`：透传输出上限。（已完成）
- 改 checkpoint 字段与持久化 / 投影。（已完成）
- 测试：`compact.test.ts`、`transcript.test.ts`、`sessionRecord.test.ts`、`projection.test.ts`、`summaryInput.test.ts`。

### P0-4 恢复语义、熔断与每请求上限

- 改 `preparation.ts`：D5/D6。（已完成）
- 改 `contracts.ts` / `turnExecutor.ts` / `providerStepRunner.ts`：D7 与 `failureReason`。（已完成）
- 测试：`preparation.test.ts` 增加“压缩失败但裁剪成功”“没有变小返回 undefined”“熔断打开仍恢复一次”；`providerStepRunner.test.ts` 覆盖超限无进展；`turnExecutor.test.ts` 覆盖 `context-exhausted` 终态映射。

### P2 工具输入边界（已否决）

- 不再实现任何按工具或按 patch 的输入字符上限；原因与替代方案见 D10。
- 单步并行工具调用数量仍无上限，保留为后续独立评估项，不影响本方案的验收。

## 验证

可观察结果：

- 长会话在到达硬上限之前触发一次压缩，成功后 usage 为 `compaction`。
- provider 超限后最多自动恢复一次；恢复没有让请求变小就得到 `context-exhausted`，错误文本包含估算与上限。
- 模型输出达到上限时，本轮以 `output-truncated` 失败，错误文本可读；截断后的工具调用不会执行，也不会触发交接。
- 最新消息本身超限时，请求内出现截断标记，或给出明确错误，不再静默失败。
- 摘要省略的最旧消息数与截断状态出现在 checkpoint 与摘要提示中。

自动化验证：

- `pnpm verify` 全绿；`apps/agent` 全量测试通过。
- 每次 `stream` 调用前的请求都经过 `assertWithinLimit`；pending images、tools、system、messages 都在闸门内；测试覆盖“仅图片导致超限”与“prepare 后不再修改请求”。
- `budget.test.ts`：8k/32k/128k/256k 均满足 `pruneAt < compactAt < inputLimit`、`retained + summary < inputLimit`；`compactAt` 只由 `inputLimit` 派生。
- `trim.test.ts`：先清空工具结果文本且 tool-call/tool-result 配对不变；清空不够才丢回合；交换单元可丢到零组或只剩最后一组；tool-call/tool-result 不拆散；文本截断后估算低于目标；无解时错误包含估算与上限。
- `convergence/*.test.ts`：管线按数组顺序执行并串起请求、证据与水印；阈值清理在未达触发点或净节省不足时不生效；压缩后清理只在压缩成功时执行且忽略“最近结果”保护；压缩阶段重建请求并重新套用水印；降级阶段按是否压缩选择目标；默认管线默认关闭清理，只有显式开启时才包含两个清理阶段。`preparation.test.ts` 覆盖 `pruneToolResults: false` 时请求保持原样且不产生清理状态。
- `compact.test.ts`：摘要输入选择从新到旧；最旧消息计入 `omittedMessages`；`summarizedMessages` 等于实际进入摘要的消息数；最新块超限被截断；provider 超限最多 2 次兜底；`maxOutputTokens` 出现在两次生成调用。
- `preparation.test.ts`：压缩失败但裁剪成功时 `recoverRequest` 返回请求；没有变小返回 `undefined`；熔断打开时 provider-overflow 仍尝试一次；手动压缩语义不变。
- `turnExecutor.test.ts`：`context-exhausted` 与 `output-truncated` 终态原因与错误文本可读。
- `providerStepRunner.test.ts`：`finishReason: "length"` 返回 `output-truncated` 且保留 provider usage，工具执行器与 handoff 均未被调用。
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

## 后果与防回退

- 压缩更早发生：长会话会多一次摘要、更早损失细节。这是为了避免整轮失败必须付的成本。
- token 估算仍保守但不精确；provider 仍可能在估算之下报超限。D3 的 2 次兜底与 D7 的一次恢复是最后防线，不能承诺 100% 自动恢复。
- 8k 级容量余量很小；4k 级容量不在支持范围。
- 单步并行工具调用数量没有上限；D10 明确不为工具输入设界，N 次调用仍可能把请求推高，由当前回合降级与工具结果预算兜底。
- 输出截断没有自动续写：本轮以 `output-truncated` 结束，需要用户再发一句或让模型把任务拆小；这是用一次明确失败换掉恢复状态机的取舍。
- 图片按 2k token 估算，大量图片仍可能压爆；本次不引入图片丢弃策略，保留为后续项。
- `postCompactTarget` 是软目标：受保护前缀（保留用户消息 + 摘要）可能使它无法达到；验收标准是最终请求 `< inputLimit`，不是一定达到目标。

## 仍需确认的点

1. 触发比例取 0.9 是否可接受？更早（0.85）更安全但摘要更频繁。
2. 恢复次数按“每个请求最多一次、必须变小”控制是否足够？若同一 Turn 内多个请求都需要恢复，会各自获得一次机会。
3. 当前回合降级允许丢弃中间交换单元，是否接受模型看不到自己刚拿到的旧工具结果（带提示）？
4. 摘要输入上限直接复用 `inputLimit`（不为摘要输出单独放宽）是否接受？
