# Note：工具结果绕过模型预算，Estimator 与「实报」口径错位

状态：已实施

## 问题

2026-12-08 的真实 CLI 会话（`43d45def-895c-4a15-8320-26b483fda3a8`，工作区 `D:\apps\Answra\apps\cli`）在状态行 `ctx 62.3k/256k` 时弹出：

```
开始自动压缩上下文（估算 859.7k / 实报 62.3k / 阈值 216k）
```

紧接着压缩失败：

```
Upstream request failed: [invalid_request_error] This model's maximum context length is
1048576 tokens; the prompt has 1244745 tokens (max_model_len)
```

用户看到「估算 859.7k、实报 62.3k」相差 13 倍，自然会认为估算器把请求放大了。

实际检查该会话的 `sessions.sqlite` 后，事实相反：

- 同一 Turn 的 `tool-result` 条目 `seq 480` / `seq 481` 分别有 **1,299,523** 与 **1,880,005** 字符，合计约 3.2 MB。
- 这两个结果是 `Grep` 的 `output_mode: "content"`，命中了 `node_modules/.vite/.../zod.js`、`dist/main.mjs`、`out/*.cjs` 等**单行 minified 文件**。
- 上游错误里的 prompt 是 **1,244,745 token**，与 3.2 MB 文本同量级。`859,668` 的本地估算不但没有放大，反而比真实请求更小。
- 状态里的 `62,298` 是**上一次成功请求**的 usage 锚点；它被当成「本次请求的实报」展示，才是看起来对不上的原因。
- 压缩摘要请求把同一份 3.2 MB 工具结果又渲染进 prompt，超过上游 1,048,576 的硬上限，压缩失败。

## 涉及范围

- `apps/agent/src/core/tool/builtin/grep/output.ts`：`GrepLine.text` 只在格式化输出时截断，结构化结果保留完整行。
- `apps/agent/src/core/transcript/projection.ts`：重建模型上下文时直接 `JSON.stringify(part.output)`，没有使用执行器的 `formatModelContent` / `resultBudget`。
- `apps/agent/src/core/transcript/memoryStore.ts`、`sessionItemDrafts.ts`、`packages/shared/src/schema/{events,conversation}.ts`、`packages/shared/src/schema/session/{item,fold}.ts`：工具结果只有原始 `output`，没有持久化模型可见文本。
- `apps/agent/src/core/context/tokenEstimate.ts`、`compaction/transcript.ts`、`preparation.ts`：估算与摘要都从原始 `output` 取文本；压缩状态把内存中的 step 实报当成本次请求的「实报」。
- `apps/agent/src/core/context/{currentTime,trim}.ts`：`trim` 把所有 `user` 消息都当回合边界，包括追加的当前时间提醒。
- `apps/cli/src/tui/app/App.tsx`、`transcript/{Transcript,VirtualTranscript,ModelErrorNotice}.tsx`：压缩失败只渲染固定常量，不显示 provider 原始错误，也不进入 transcript 选中区。
- 测试：`apps/agent/test/core/{transcript/projection,sessionItemDrafts,tokenEstimate,context/preparation,context/trim,context/currentTime,tool/grepOutput,tool/builtinTools,tool/registry,agent/toolCallExecutor,agent/providerStepRunner}`、`apps/cli/test/tui/app/tui.compaction.test.tsx`、`packages/shared/test/sessionItems.test.ts`。

## 根因

1. **模型可见文本在 transcript 边界丢失。** 工具执行时 `executeToolCall` 已经按 `resultBudget` 生成 `modelContent`（Grep 上限 20k 字符），但只有单次 AI SDK 请求通过 `toModelOutput` 用到它；下一次 `prepare` 从内存 / SQLite 重建请求时，`projection.ts` 直接序列化原始结构化 `output`，预算被绕过。
2. **Grep 的结构化输出本身无界。** `truncateLine(500)` 只作用于 `formatGrepOutput`，`GrepLine.text` 仍是完整行；一条 minified 命中就能产生数 MB 文本。
3. **压缩摘要把同一份无界结果再送一次。** `renderMessagesForSummary` 同样序列化原始 `output`，单条消息就超过上游窗口；`dropOldestSummaryMessage` 只能丢整条消息，丢不掉消息内的巨型结果，所以压缩必然失败。
4. **`measuredTokens` 混用了两个概念。** `preparation.ts` 把内存中的 step 实报下界（`measuredFloor`，用于触发判定）也写进压缩状态；当前请求前缀与锚点不一致时，这个数字根本不属于本次请求，UI 却把它显示为「实报」。
5. **执行器契约有静默降级旁路。** `toolCallExecutor.ts` 的 `toModelExecution` 把任何非 `ModelToolExecution` 返回值当作成功、并补一个空 `modelContent`。宿主或测试只要绕过 `createAuthorizedToolSet` 直接构造 `ToolSet`，就能产出一条没有模型可见文本、且未经过结果预算的工具终态。
6. **裁剪把 synthetic 时间提醒当成回合边界。** AI SDK 自行结算的 `tool-result` / `tool-error` 事件在落库时也没写 `modelContent`，旧条目回退会重新序列化原始输出。
7. **压缩失败后只剩下时间提醒。** 真实会话压缩失败后，请求只剩 system + 当前时间提醒（约 14.6k token），模型只能回复「我需要你的具体任务」。原因是 `dropOldestTurn` 把提醒那条 `user` 消息当作「下一轮」，删掉了整个当前回合。
8. **失败原因不可见、不可复制。** TUI 只渲染 `COMPACTION_FAILURE_TEXT` 常量，provider 原始错误留在 snapshot 里没人读；固定行也不在选择区内，用户无法复制贴给上游。

## 修复

1. **工具结果持久化模型可见文本。** `tool-execution-finished` 事件增加可选 `modelContent`；`sessionItemDrafts` 写入 `tool-result` 条目，`fold` / `memoryStore` 折回 `ConversationMessagePart.modelContent`。执行器已有预算，不再在 transcript 层重复计算。
2. **重建上下文优先使用 `modelContent`。** `projection.ts` 的 completed / failed 分支、`tokenEstimate.ts` 的 `estimateToolResultTokens`、`compaction/transcript.ts` 的摘要渲染都改为 `part.modelContent ?? boundedToolOutputText(part.output)`。
3. **旧条目有界回退。** 新增 `core/transcript/toolOutputText.ts`，旧条目（无 `modelContent`）最多序列化 50,000 字符后加截断标记，避免历史里的 3.2 MB 结果再次进入请求或摘要。
4. **Grep 在解析时截断单行。** `addLines` 写入 `GrepLine.text` 前调用 `truncateLine`，结构化结果与格式化输出使用同一 500 字符上限。
5. **「实报」只展示覆盖当前请求的锚点。** `preparation.ts` 的 `measuredTokens` 只取 `decisionEstimate.measuredTokens`；`measuredFloor` 仍参与触发判定，但不再冒充本次请求的实测值。
6. **执行器契约 fail-closed。** `toolCallExecutor.ts` 的 `toModelExecution` 只接受 `ModelToolExecution`，其余抛出 `ToolExecutionContractError`（带工具名）；`tool-execution-finished` 无论模型文本是否为空都显式写 `modelContent`，不再省略字段。
7. **SDK 结算结果也写模型文本。** `sessionItemDrafts.ts` 与 `memoryStore.ts` 的 `tool-result` / `tool-error` 分支分别用 `boundedToolOutputText(event.output)` / `event.errorText` 写 `modelContent`，避免 SDK 自行结算的事件绕过执行器预算。
8. **synthetic 时间提醒不算回合边界。** `currentTime.ts` 新增并导出 `isCurrentTimeReminderMessage`；`trim.ts` 的 `dropOldestTurn` / `isUserTurnStart` 只把真实用户消息当回合起点。只剩一个真实回合时不再删到底，而是按超限 fail-closed。
9. **压缩失败原因进入可选中 transcript。** `App.tsx` 计算 `compactionError`（`Error compacting conversation: <provider errorText>`，无 `errorText` 时才用兜底常量），经 `VirtualTranscript` → `Transcript` → `TranscriptTail` → `ModelErrorNotice` 渲染为 `SelectableText`；`tailMeasureKey` 纳入该文本长度，保证测量缓存随错误更新。

## 决定

- 模型可见文本属于**工具执行事实**，必须在写 transcript 时固化，而不是在投影时重新推断。这样同一份结果在首次请求、下一步重建、恢复和摘要中完全一致。
- 原始 `output` 继续保留给 UI（工具行、详情、折叠组）；`modelContent` 只服务模型上下文与估算。
- 旧数据不做迁移：读取时按固定上限回退即可，避免为一次性数据引入 schema 迁移和回写。
- **模型可见文本是工具执行器的产出，不是宿主可选项。** 任何 `ToolSet` 的 `execute` 必须返回 `ModelToolExecution`；拿不到就失败，不允许用空文本或原始输出顶替。
- **synthetic 提醒不是用户回合。** 当前时间提醒只补充时间事实；判断回合边界必须用 `isCurrentTimeReminderMessage` 排除它，否则裁剪会删掉用户真正的问题。重复追加的提醒仍然是 synthetic，不能因为消息里有多个提醒部分就当成用户请求。
- **SDK 结算的 `tool-result` 只能走有界回退。** 本地工具由 `modelToolSet` 移除 `execute` 后交给项目执行器，正常路径一定是 `tool-execution-finished` 并携带执行器预算好的 `modelContent`；只有未知工具、非法输入或 provider 自己执行的工具才会由 SDK 直接产出 `tool-result`，它们没有 `resultBudget`，只能按固定上限序列化。
- **压缩失败必须可见且可复制。** provider 原始 `errorText` 是失败事实，必须进入 transcript 选中区；兜底常量只用于没有错误文本的情况，不能覆盖真实原因。
- 不按上游错误文案调整窗口，也不把 256k 改大；本次错误证明本地估算没有高估，问题在模型可见文本的边界。

## 曾考虑的替代方案

- **只在 `projection.ts` 加固定字符上限。** 舍弃：上限是第二个预算来源，会与各工具 `resultBudget` 漂移；新条目应复用执行器已经算好的文本。
- **只修 Grep。** 舍弃：Grep 只是本次触发点；`Read`、`WebFetch`、MCP、`RunCommand` 都可能返回大文本，投影层必须有统一边界。
- **在压缩时临时裁剪摘要输入。** 舍弃：治标；下一次普通请求仍会把无界结果送进模型，压缩只是把同一问题推迟。
- **把 `measuredFloor` 继续显示为「实报」，改文案为「上次实报」。** 舍弃：它不是上一次的实报，而是本 Turn 的 step 下界（还可能扣过 `savedTokens`）；只有锚点覆盖当前前缀时才是真事实。
- **给旧条目做一次性 SQL 数据迁移。** 舍弃：payload 是不可变终态条目，回写历史会破坏 append-only 语义；有界回退已能保证请求安全。
- **保留 `toModelExecution` 的裸值兜底，改在投影层再补上限。** 舍弃：那等于承认「模型可见文本可以在执行器之外重新推断」，与本次修复的核心边界矛盾；裸值本身也没有经过 `formatModelContent` / `resultBudget`，补不出正确的预算文本。

## 后果与防回退

- 正面：Grep 单条结果从 MB 级降到 500 字符/行；重建请求、估算和摘要使用同一份预算文本；压缩不会再因单条巨型结果必然失败；压缩提示中的「实报」要么属于当前请求，要么不显示。
- 代价：`tool-result` 条目会同时保存原始 `output` 与 `modelContent`，单条最多多出一份工具预算大小的文本（Grep 20k、Read 256k）；这是可解释的存储成本。
- 防回退：
  - 不得让 `projection.ts`、`tokenEstimate.ts`、`compaction/transcript.ts` 重新直接序列化 `part.output` 而不经过 `modelContent` / `boundedToolOutputText`。
  - 新增工具必须提供 `formatModelContent`（或依赖默认序列化）并配置 `resultBudget`；`exposeOutput` 只影响 UI，不改变模型文本。
  - 不得恢复 `toModelExecution` 的裸值降级；`tool-execution-finished` 必须始终携带 `modelContent`（允许空串，不允许省略）。
  - `measuredTokens` 只能来自覆盖当前请求前缀的锚点，不得把 `latestMeasured` / `measuredFloor` 写回压缩状态。
  - Grep 的行截断必须发生在解析阶段；只截格式化输出会让结构化结果重新变大。
  - `trim.ts` 不得再把任何 `user` 消息直接当回合边界；新增 synthetic user 消息必须提供类似 `isCurrentTimeReminderMessage` 的谓词，否则压缩失败时可能再次删光当前对话。
  - `modelToolSet` 必须继续移除本地工具的 `execute`；把本地工具重新交给 SDK 执行会让 `tool-result` 绕过 `resultBudget`。
  - SDK 结算的 `tool-result` / `tool-error` 分支必须与执行器一样写 `modelContent`，不得只写 `output` / `errorText`。
  - TUI 压缩失败不得退回只显示固定常量；有 provider `errorText` 时必须显示并放进 transcript 选中区。

## 验证

- 真实会话证据：`sessions.sqlite` 中 `43d45def-...` 的 `tool-result` 3,818,399 字符；`compaction.estimatedTokens = 859,668`；上游报 1,244,745 token；`usageAnchor.inputTokens = 62,298`。
- `pnpm --filter @answra/agent exec vitest run`：151 个文件、1,204 个用例通过。
  - `projection.test.ts`：有 `modelContent` 时回放预算文本；旧条目 200k 输出被压到 50k 上限。
  - `tokenEstimate.test.ts`：估算使用 `modelContent`，不再按 400k 原始输出计数。
  - `grepOutput.test.ts`：结构化 `lines[].text` 本身被截到 500 字符。
  - `sessionItemDrafts.test.ts` / `packages/shared/test/sessionItems.test.ts`：`modelContent` 能写入条目并折回 part；SDK 结算的超大 `tool-result` 也会被有界化。
  - `preparation.test.ts`：锚点前缀失效时压缩状态不写 `measuredTokens`；压缩失败且当前只剩一个真实回合（尾部是时间提醒）时抛 `ContextLimitExceededError`，不会返回只剩提醒的请求。
  - `trim.test.ts` / `currentTime.test.ts`：时间提醒不作为回合边界；只剩提醒时 fail-closed；合并进真实用户消息的提醒仍按回合起点处理；重复追加的提醒仍被识别为 synthetic。
  - `toolCallExecutor.test.ts`：裸值 `ToolSet` 抛 `ToolExecutionContractError` 且不写终态、不继续执行后续调用；空 `modelContent` 仍显式落事件。
  - `registry.test.ts`：`toModelOutput` 收到执行器契约之外的值时抛 `ToolExecutionContractError`，不会回退到原始输出。
  - `providerStepRunner.test.ts`：旁路 `ToolSet` 让项目 Step 以契约错误失败，且不产生 `tool-execution-finished`。
- `apps/cli/test/tui/app/tui.compaction.test.tsx`：压缩失败显示 provider 原始错误、运行结束后仍可见、无错误文本时用兜底常量；`selectionStore.selectAll()` 能取到原始报错。
- `pnpm --filter @answra/cli exec vitest run`：85 个文件、627 个用例通过。
- `pnpm --filter @answra/shared exec vitest run test/sessionItems.test.ts test/schema.test.ts`：42 个用例通过。
- `pnpm --filter @answra/{agent,cli} typecheck`：通过。
- `pnpm exec biome check`（本次变更文件）：通过。
