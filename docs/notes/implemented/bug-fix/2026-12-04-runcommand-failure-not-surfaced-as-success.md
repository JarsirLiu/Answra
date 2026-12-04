# Note：RunCommand 非零退出码不再被当成成功

状态：已实施

## 问题

CLI coding agent 反复执行 `rg`。Windows 上没有 `rg`，PowerShell 返回非零退出码并打印「无法将“rg”项识别为 cmdlet」，但工具结果始终以成功返回，模型只看到一段普通文本，没有失败信号，于是继续重试同一条命令。

问题不在 `rg` 是否存在，而在于执行链丢掉了失败状态：只要工具 handler 正常返回，`tool-execution-finished` 就写死 `success: true`，模型拿到的 `tool-result` 永远是成功结果。

## 涉及范围

- 工具契约与执行：`apps/agent/src/core/tool/contracts.ts`、`executor/executeToolCall.ts`、`registry.ts`、`index.ts`
- Agent 执行循环：`apps/agent/src/core/agent/toolCallExecutor.ts`
- 事件与持久化：`packages/shared/src/schema/events.ts`、`schema/session/fold.ts`、`apps/agent/src/core/transcript/memoryStore.ts`、`sessionItemDrafts.ts`
- 模型投影与 UI 投影：`apps/agent/src/core/transcript/projection.ts`、`core/context/tokenEstimate.ts`、`packages/ui/src/app/conversationParts.ts`、`conversationItems.ts`
- RunCommand 语义：`apps/agent/src/core/tool/builtin/runCommand/tool.ts`、新建 `runCommand/semantics.ts`
- 表面：desktop 与 CLI 共用的工具链、durable 条目、live 事件与工具展示；不改变 shell 执行器、会话管理器与提示词。

## 根因

- `toolCallExecutor.ts` 的 `appendToolFinish` 只接受裸输出，事件固定为 `result: { success: true, output }`，没有失败分支。
- provider 的工具结果有 `text` 与 `error-text` 两种语义；把退出码写进成功结果的文本里，模型不会把它当失败。
- `packages/shared/src/schema/events.ts` 早已声明 `{ success: false, errorText }` 变体，但执行链从未产生它，schema 与实现脱节。

## 修复

- `ToolEntry` 新增 `failureOf(output, input)`：handler 正常返回后判断「执行完成但结果失败」，返回 `ToolResultFailure`；失败仍保留 `formatModelContent` 的输出。
- `executeToolCall` 在结果预算之后调用 `failureOf`，失败结果同时带 `output`（模型可见文本）与 `error`（失败码和原因），新增错误码 `operation-failed`。
- `ToolRegistry` 的 `execute` 改为返回 `ModelToolExecution`；`toolCallExecutor` 据此写出 `tool-execution-finished`：
  - `success: true` 保持原样；
  - `success: false` 写 `errorText: "命令退出码 N"` 与完整 `output`；
  - 没有 `output` 的参数/超时/基础设施失败，`errorText` 取 `modelContent`，保留「工具调用失败（code）：…」上下文。
- 失败事件允许携带 `output`；`memoryStore`、`sessionItemDrafts`、`foldSessionItems` 都保留它。`projection.ts` 对失败 part 使用 provider 的 `error-text` 通道，文本优先取 `output`，只有没有输出时才退回 `errorText`。`tokenEstimate` 按实际发送内容计入。
- UI 的 live 投影与条目重放同样保留失败输出，RunCommand presenter 仍能从 `Exit code: N` 文本解析出结果行和详情。
- `RunCommand` 接入语义：非零退出码、超时、会话被终止都是 `operation-failed`。复刻 Claude Code `BashTool/commandSemantics.ts` 的规则：`grep` / `rg` / `find` / `diff` 退出 1 表示「没有匹配 / 部分目录不可读 / 文件有差异」，不算失败；Windows 补 `findstr`。只有单条简单命令才应用该豁免，含 `| ; & > <`、反引号或换行的命令行退回「非零即失败」。

## 决定

- 失败必须是工具结果的一等状态，不能靠提示词、重试或输出文本里的约定来表达。
- 失败仍保留完整输出：错误通道只表达状态，模型和用户都需要看到命令实际打印了什么。
- 退出码语义按命令判定，而不是全局放宽；`cd 缺失目录 && rg x` 这类复合命令的聚合退出码不能套用 `rg` 的「1 = 无匹配」。
- 续接 shell 会话时拿不到原始命令，退出码按默认语义处理，接受这一保守误报。

## 曾考虑的替代方案

- **在提示词里禁止 `rg`、要求改用 Grep/Glob：** 舍弃。`coding/context.ts` 已经注入 Windows/PowerShell 事实；`rg` 只是任意 shell 命令的一例，禁一个名字不能修复「失败被当成功」的协议缺陷，也会限制模型执行其他命令。
- **把 `rg` 所在目录或 `node_modules/.bin` 注入 PATH：** 舍弃。本机 `rg.ps1` 被 PowerShell 执行策略拦截，`rg` 也可能以 `.exe` / `.cmd` 等形式存在；命令成败语义必须与某个二进制是否恰好可见解耦。
- **把非零退出视为 handler 抛错：** 舍弃。抛错会丢失 stdout/stderr，打断 step 语义，UI 也拿不到可展示输出；工具业务失败应走结果通道。
- **所有退出码 1 都当成功：** 舍弃。会把 `cd` 失败、脚本错误等真实失败吞掉，正是 Claude Code 在复合命令上退回默认语义的原因。
- **新增 Glob 工具替代 shell 检索：** 舍弃（本轮 P0）。Glob 是模式语法，不能执行 `rg` 之外的任意命令；失败语义仍需修复，工具扩容不在本缺陷范围。

## 后果与防回退

- 模型现在会收到 `error-text`，能明确知道命令失败并按输出自救；UI 同时保留退出码与完整输出。
- 参数校验、超时、aborted 等失败仍走原有 `modelContent`，行为不变。
- 含管道/重定向/顺序执行的命令退出 1 会被判失败，这是有意的保守误报。
- 会话续接的退出 1 也会判失败，直到会话记录原始命令为止。
- 防回退测试必须覆盖：
  - 非零退出码产生 `operation-failed` 且保留 `Exit code: N` 输出；
  - `rg` / `grep` / `find` / `findstr` / `diff` 单条命令退出 1 不算失败；
  - 复合命令行退出 1 仍算失败；
  - 失败事件经条目、fold、模型投影与 UI 投影都保留输出；
  - 失败工具结果的 token 估算包含实际输出。

## 验证

- `pnpm --filter @answra/agent typecheck`
- `pnpm --filter @answra/shared test`（119 例通过）
- `pnpm --filter @answra/agent test`（132 个文件、1048 例通过）
- `pnpm --filter @answra/ui exec vitest run test/conversationParts.test.ts test/conversationItems.test.ts test/toolPresentation.test.ts test/conversationView.test.ts`（67 例通过）
- `pnpm --filter @answra/ui typecheck`
- 新增用例：`test/core/tool/shell/semantics.test.ts`（退出码语义）、`shellTools.test.ts`（退出码/超时失败）、`executeToolCall.test.ts`（failureOf 保留输出）、`registry.test.ts`、`sessionItemDrafts.test.ts`、`projection.test.ts`、`tokenEstimate.test.ts`、`packages/shared/test/sessionItems.test.ts`、`packages/ui/test/conversationParts.test.ts`、`conversationItems.test.ts`
- 真实 CLI 行为仍需由用户在 Windows 11 实机复验：执行不存在的 `rg`，预期工具标记失败且模型改用其他手段。
