# Note：Bash 失败时把会话快照 JSON 当命令输出整段打印

状态：已实施

## 问题

CLI 里一条命令以非零退出码失败后，折叠态的 tool 行只应给出失败行与少量预览，实际却打印出一大段单行 JSON：

```text
● Bash(cd D:\apps\Answra\apps\agent; npx vitest run ...)
  ⎿  Error: 命令退出码 1
      (ctrl+o to expand)
  ⎿  {"status":"completed","sessionId":"e8f8d999-...","stdout":"","stderr":"        at async
     Vite...
```

JSON 没有换行，按终端宽度回绕后占十几行，把整屏刷掉；`stderr` 里的 `\r\n` 也只以转义形式出现。用户此时还没按 Ctrl+O，看到的就是这段原始序列化文本。

## 涉及范围

- 代码/模块：`packages/ui/src/tool-presentation/tools/runCommand.ts`
- 测试：`packages/ui/test/toolPresentation.test.ts`、`apps/cli/test/tui/transcript/tool/tui.toolPresentation.test.tsx`
- UI/进程/协议/持久化表面：仅 CLI/UI 投影；事件、会话条目与模型上下文格式都不变，历史记录同样受益
- 相关 Note：[tool 行与服务端输出预算](./2026-12-08-tool-output-budget-and-stale-measured-tokens.md)

## 根因

执行器契约规定，业务失败时 `ToolFailure.output` 保存的是**模型可见文本**（`apps/agent/src/core/tool/executor/executeToolCall.ts`），而不是结构化输出；`RunCommand` 的 `formatModelContent` 对可续接 shell 会话直接 `JSON.stringify(snapshot)`，于是失败结果是一行 JSON 字符串。

`presentRunCommand` 的结构化解析只认 `{ kind: "session", snapshot }`，拿到字符串后落到 legacy 文本分支，把整段 JSON 当成 `stdout` 塞进详情，按原样渲染。折叠态限制的是「行数」，一行超长文本仍会回绕成十几行。

## 决定

在 `presentRunCommand` 的结构化解析之后、legacy 文本分支之前，增加一步「失败快照文本」还原：

- 仅当 `context.output` 是字符串、去掉首尾空白后以 `{` 开头、且 `JSON.parse` 成功、并满足快照形状（`status`/`stdout`/`stderr` 三个字符串字段）时才采用。
- 还原后复用已有的快照路径：`resultLine` 由状态与退出码生成，`meta` 显示 `session <id>`，详情按 `stdout`/`stderr` 的真实换行渲染。
- 解析失败（例如超过 16KB 预算被截断、JSON 已不完整）时保持现有 legacy 行为，不猜测、不拼半截 JSON。

## 修复

- `presentRunCommand` 新增 `parseSnapshotJson`：结构化解析失败后，若 `output` 是字符串且能解析成快照形状，就走快照路径，不再进入 legacy 文本分支。
- 快照路径复用现有渲染：失败行仍由 `errorText` 表达，`meta` 显示 `session <id>`，详情取 `stdout`/`stderr` 并按真实换行截到 3 行预览。
- 补两条回归：UI 投影断言 JSON 文本被还原成三行详情；CLI 折叠态断言不出现 `"sessionId"`、`\r\n` 字面量，且第 4 行留给 Ctrl+O。

## 曾考虑的替代方案

- **改执行器的失败结果，保留结构化 `output`：** 舍弃。`ToolFailure.output` 的契约是模型可见文本且经过统一预算，改类型会牵动事件、持久化和所有工具的失败路径，收益只在 UI 一处。
- **把 `formatModelContent` 改成多行可读文本：** 舍弃。这会改变模型上下文格式与多份既有测试契约，且已经落库的历史条目仍然是 JSON，无法修复用户当前看到的记录。
- **在 UI 里用正则抠 `stdout`/`stderr` 字段：** 舍弃。手写解析转义不可靠，按 JSON 解析并校验形状更简单。

## 影响表面

- 失败的可续接 shell 会话（含历史记录）在折叠态只显示失败行、`session <id>` 与前三行真实输出；Ctrl+O 展开后同样是按行文本。
- 成功路径（结构化快照或一次性结果）不变。
- 一次性命令失败仍走原有 legacy 文本解析，行为不变。

## 后果与防回退

- 新增的还原只处理「RunCommand 失败时的模型文本」这一种输入；不要把 legacy 解析整体换成 JSON 猜测，也不要在执行器里放弃 `ToolFailure.output` 的文本契约。
- 超过 `TOOL_OUTPUT_MAX_BYTES`（16KB）的失败文本会被截断成非法 JSON，此时仍会按文本展示。这是有意的降级：要彻底消除，需要另议「失败结果是否保留结构化输出」，不能靠放宽预算。

## 验证

- `pnpm --filter @answra/ui exec vitest run test/toolPresentation.test.ts`：新增用例把失败快照 JSON 还原为 `session shell-9` + 三行 stderr 详情。
- `pnpm --filter @answra/cli exec vitest run test/tui/transcript/tool/tui.toolPresentation.test.tsx`：折叠态断言不出现 `"sessionId"` 与 `\r\n` 字面量、只显示前三行，并保留 `Error: 命令退出码 1`。
- `pnpm --filter @answra/agent typecheck`、`packages/ui` 的 `tsc --noEmit` 与 Biome 均通过。
