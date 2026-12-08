# Note：CLI 工具行对齐 Claude Code 的失败与折叠展示

状态：已实施

## 问题

工具调用行与 Claude Code TUI 的视觉语言不一致，失败时尤其明显：

- 标题行在 `Glob(Glob)` 后面追加 `· failed`，而 Claude Code 只用红点 + `Error:` 结果行表达失败。
- 失败时仍把原始 JSON `Input` 作为详情展开，长输入会直接灌满 transcript。
- 完成态圆点使用正文色，失败态整行变红；Claude Code 用绿点表示完成、红点表示失败，标题保持常规文字色。
- 失败详情没有行数上限，多行错误会把 transcript 撑开。

## 涉及范围

- `apps/cli/src/tui/transcript/tool/ToolCallHeader.tsx`：去掉状态后缀，圆点按完成/失败着色。
- `apps/cli/src/tui/transcript/tool/ToolResultLine.tsx`：失败行 `Error: ...`、折叠 10 行、超出提示 `… +N lines (ctrl+o to see all)`。
- `apps/cli/src/tui/transcript/tool/ToolCall.tsx`：失败即使没有 `errorText` 也渲染错误行，并传入 `expanded`。
- `apps/cli/src/tui/transcript/tool/ToolDetails.tsx`：`other` 类别详情在折叠态隐藏。
- `apps/cli/src/tui/transcript/tool/groups/ToolGroupRow.tsx`：折叠组同样使用绿点/红点，标签不再整行变红。
- `apps/cli/src/tui/transcript/tool/toolLayout.ts`：新增 `TOOL_COLLAPSED_ERROR_LINES`、`isCollapsedDetailHidden` 与 `showsToolErrorLine`（渲染与高度估算共用的错误行判定）。
- `apps/cli/src/tui/transcript/virtualLayout.ts`：高度估算同步错误行上限与折叠隐藏规则。
- 测试：`apps/cli/test/tui/transcript/tool/tui.toolPresentation.test.tsx`。

## 根因

1. `ToolCallHeader` 把 `state` 展开成标题后缀，失败态文案直接拼在行尾。
2. 失败详情依赖 presenter 的 `errorText`，但未知工具与部分失败没有该字段，结果行不渲染；同时 fallback presenter 把 input/output 都做成可展开详情，折叠态没有隐藏规则。
3. `ToolDetails` 只对 `search` / `web` / `skill` 隐藏折叠详情，`other` 不在名单内。
4. `virtualLayout` 的失败高度固定按 1 行估算，和实际多行错误不一致，滚动位置会漂移。

## 修复

- 标题行只保留「圆点 + 粗体动作名 + 参数」；完成绿点、失败红点，失败不再追加状态后缀。中断/拒绝没有失败原因可展示，仍以 `· interrupted` / `· denied` 标识。
- 失败行统一渲染 `Error: <原因>`；`工具调用失败（X）：` 前缀由 `@answra/ui/tool-presentation` 的 `toolFailureText` 剥掉，避免看起来像异常堆栈。
- 折叠态错误最多 10 行，第 11 行起显示 `… +N lines (ctrl+o to see all)`；`Ctrl+O` 展开后显示完整错误。
- 错误未超过 10 行但仍有折叠详情时，保留 `(ctrl+o to expand)` 提示；已显示截断提示则不重复。
- 未知工具（`other` 类别）的 input/output 详情只在展开态出现；折叠态仅保留标题与结果行。
- `virtualLayout` 与渲染共用行数上限、折叠隐藏判断和错误行判定，避免估算与真实高度分叉。

## 决定

- 失败只由「红点 + `Error:` 行」表达，不在标题追加 `· failed`；中断/拒绝不伪造失败原因，只在标题保留状态词。
- 完成态使用 `TUI_THEME.success`，失败使用 `TUI_THEME.error`；绿色只用于状态点，不改变文字色。
- 折叠详情规则和错误行判定收进 `toolLayout.ts` 的纯函数，渲染与高度估算都调用它，不再各自维护类别名单或谓词。
- 错误行上限与 Claude Code 一致取 10 行；该常量是渲染与估算的单一来源。

## 曾考虑的替代方案

- **保留 `· failed` 后缀：** 舍弃。与 Claude Code 不一致，且失败信息已经在结果行完整表达。
- **失败时自动全部展开错误：** 舍弃。多行错误会瞬间占满 transcript，破坏滚动位置；折叠 + `Ctrl+O` 与现有展开交互一致。
- **在 presenter 层把未知工具的输出删掉：** 舍弃。未知工具的输出对排查仍有价值，只是不该在折叠态出现；隐藏规则属于宿主展示层。
- **按字符数而不是行数截断错误：** 舍弃。错误的关键信息常在后几行（堆栈结尾、实际退出原因），按行截断更符合阅读顺序。

## 后果与防回退

- 成功/失败工具行的视觉与 Claude Code 对齐；失败不再出现 `Glob(Glob) · failed`。
- 折叠态不再出现原始 JSON Input；需要时用 `Ctrl+O` 查看。
- 折叠错误固定最多 10 行，第 11 行起有明确提示，且虚拟高度估算与实际渲染一致。
- 回归保护：
  - `tui.toolPresentation.test.tsx`：Glob 显示为 `Search(pattern: ..., path: ...)`、失败行 `Error:` 且无 `· failed`、15 行错误折叠为 10 行并提示 `+5 lines`、短错误仍有折叠详情时保留展开提示、中断工具保留 `· interrupted` 且不显示 `Error:`、未知工具折叠隐藏 input/output 且展开可见。

## 验证

- `pnpm --filter @answra/cli exec vitest run test/tui/transcript/tool/tui.toolPresentation.test.tsx`：18 个用例通过。
- `pnpm --filter @answra/cli test`：84 个文件、615 个用例通过。
- `pnpm --filter @answra/cli typecheck`：通过。
- 现有 Read / Grep / Skill / Edit / RunCommand / WebFetch / WebSearch 展示用例全部保持通过。
