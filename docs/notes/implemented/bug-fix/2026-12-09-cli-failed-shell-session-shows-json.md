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

- 代码/模块：`apps/agent/src/core/tool/contracts.ts`、`apps/agent/src/core/tool/executor/executeToolCall.ts`、`packages/ui/src/tool-presentation/tools/runCommand.ts`
- 契约与文档：`packages/shared/src/schema/events.ts` 中失败结果的注释
- 测试：`apps/agent/test/core/tool/executeToolCall.test.ts`、`apps/agent/test/core/tool/shell/shellTools.test.ts`、`packages/ui/test/toolPresentation.test.ts`、`apps/cli/test/tui/transcript/tool/tui.toolPresentation.test.tsx`
- UI/进程/协议/持久化表面：失败结果的事件/持久化载荷与 CLI 投影；`modelContent` 与模型上下文格式不变
- 相关 Note：[tool 行与服务端输出预算](./2026-12-08-tool-output-budget-and-stale-measured-tokens.md)

## 根因

这是两层问题叠在一起：

1. **执行器把失败结果的结构化输出丢了。** 业务失败时 `executeToolCall` 返回 `output: bounded`，即模型可见文本；`ToolFailure.output` 的注释也把它定义为「供事件、持久化与 UI 展示」的文本。成功路径保留结构化 `output`，失败路径只剩字符串，UI 没有可用的数据来源。
2. **RunCommand 的会话模型文本是一行 JSON。** `formatModelContent` 对可续接会话直接 `JSON.stringify(snapshot)`，presenter 只认 `{ kind: "session", snapshot }` 形状，拿到字符串后落进 legacy 文本分支，把整段 JSON 当成命令输出渲染。折叠态限制的是「行数」，一行超长文本仍会回绕成十几行。

## 决定

- **根修：业务失败也保留结构化输出。** `executeToolCall` 在 `failureOf` 命中时返回 `output: entry.exposeOutput ? output : bounded`，与成功路径同源；模型仍只消费 `modelContent`。`ToolFailure.output` 与 `ModelToolExecution` 失败分支的类型放宽为 `unknown`。
- **UI 只消费结构化结果。** 失败快照走与成功快照相同的路径：`resultLine` 由状态与退出码生成，`meta` 显示 `session <id>`，详情按 `stdout`/`stderr` 的真实换行渲染。
- **历史条目做受限兼容。** 修复前落库的失败条目只有 JSON 文本；presenter 在执行器结构化解析之后、legacy 文本分支之前增加一步「快照 JSON 文本还原」，仅当字符串以 `{` 开头、`JSON.parse` 成功且满足 `status`/`stdout`/`stderr` 形状时才采用。解析失败则保持原样，不猜测。
- **不改 `formatModelContent`。** 模型看到的会话文本格式维持现状，避免同时改动模型上下文契约与多份既有测试。

## 修复

- `ToolFailure.output` / `ModelToolExecution` 失败分支的类型从 `string` 放宽为 `unknown`，注释改为「结构化结果，模型只消费 `modelContent`」。
- `executeToolCall` 的失败分支按 `exposeOutput` 决定返回结构化输出还是模型文本；`toolSet` 与事件写入无需改动即可透传。
- `presentRunCommand` 增加历史 JSON 文本还原，复用已有的 `parseSnapshot` 形状校验，不新增第二套快照字段解析。
- 回归覆盖：执行器保留结构化失败输出、失败快照按行投影、CLI 折叠态不出现 `"sessionId"` / `\r\n` 字面量且只显示前三行。

## 曾考虑的替代方案

- **只在 presenter 解析 JSON 文本：** 舍弃为唯一方案。它把模型可见文本当成数据格式，工具一改文本就会被静默降级；现在只保留为历史兼容，新条目不再依赖它。
- **把 `formatModelContent` 改成多行可读文本：** 舍弃。会改变模型上下文格式与既有测试契约，而且已经落库的历史条目仍然是 JSON，修不到用户当前看到的记录。
- **迁移数据库里的旧条目：** 舍弃。需要一次性重写历史 payload，代价大于一个受限的兼容解析。
- **失败输出不设上限：** 舍弃。结构化结果仍受工具自身输出上界约束（RunCommand 每路默认 8000 字符），不引入无界持久化。
- **在 UI 里用正则抠 `stdout`/`stderr` 字段：** 舍弃。手写转义解析不可靠，按 JSON 解析并校验形状更简单。

## 影响表面

- 新写入的失败条目，`output` 是结构化对象；任何依赖失败 `output` 为字符串的下游（测试或工具）必须改用 `modelContent`。
- 失败的可续接 shell 会话在折叠态只显示失败行、`session <id>` 与前三行真实输出；Ctrl+O 展开后同样是按行文本。
- 成功路径、模型上下文与 `modelContent` 预算均不变。

## 后果与防回退

- 结构化 `output` 是 UI/持久化的唯一数据来源；不得再为某个工具在 presenter 里把模型文本反序列化成状态（历史兼容除外，且必须带形状校验）。
- `ToolFailure.output` 不是模型输入；模型文本只走 `modelContent`，两者不能互相替代。
- 超过 `TOOL_OUTPUT_MAX_BYTES`（16KB）的旧 JSON 文本会被截断成非法 JSON，此时历史兼容退回文本展示。要彻底消除，需要另议历史迁移，不能靠放宽预算。
- `presentRunCommand` 中 JSON 文本还原只服务修复前的记录；新增失败条目不应再生成该形状。

## 验证

- `apps/agent/test/core/tool/executeToolCall.test.ts`：新增「keeps the structured output for an exposed business failure」，断言 `output` 是快照对象、`modelContent` 仍是文本。
- `apps/agent/test/core/tool/shell/shellTools.test.ts`：失败用例改为断言 `modelContent`，并对退出码/超时补结构化 `output` 断言。
- `packages/ui/test/toolPresentation.test.ts`：结构化失败快照按行投影；历史 JSON 文本仍能还原。
- `apps/cli/test/tui/transcript/tool/tui.toolPresentation.test.tsx`：折叠态不出现 `"sessionId"` 与 `\r\n` 字面量，只显示前三行，保留 `Error: 命令退出码 1`。
- 命令：`pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/agent exec vitest run test/core/tool/...`、`pnpm --filter @answra/ui test`、`pnpm --filter @answra/cli exec vitest run test/tui/transcript/tool/tui.toolPresentation.test.tsx`、`pnpm notes:check`。
