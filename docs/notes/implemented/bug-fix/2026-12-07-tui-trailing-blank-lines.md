# Note：TUI 正文尾部换行被逐行渲染成大片空白

状态：已实施

## 问题

CLI transcript 里，assistant 的正文块之间出现 3–6 行空白，与 Claude Code 的紧凑排版明显不同：同一段对话在 Claude Code 里是「一个空行」，在 Answra CLI 里是一屏空档。实际表现是每条正文与下一个工具调用之间被拉开，越往后越像被切成互不相关的片段。

用户报告为「CLI 间距突然变大」，因此需要先分清是渲染回归还是内容差异。

## 根因

两件事叠加，缺一不可：

1. **模型输出**：部分模型/端点会在正文末尾追加 1–5 个换行。持久化层按原样保存，例如同一轮里连续的文本条目分别以 `\n\n`、`\n\n\n\n\n` 结尾。这是模型行为，不是 CLI 写入逻辑。
2. **渲染层**：`parseMarkdownBlocks` 按行切分，每个空行都会渲染成一行占位；`MessageRow` 又给每个内容块加 `marginTop={1}`。于是「尾部 4 个换行 + 1 行块间距」= 5 行空白。

Claude Code 的 `Markdown` 在渲染前做 `content.trim()`，`isEmptyMessageText` 也用 `trim() === ''` 判断空块，所以同样的输出在那边不会产生多余行。

另有一处独立偏差：`countMarkdownLines` 把代码块/表格的 `marginY={1}` 一律算成上下各一行，但 Ink 渲染的**最后一个块**没有下方留白行。估算比实际多 1 行，未测量的行会因此多留一行空白。

## 涉及范围

- `apps/cli/src/tui/transcript/markdown/blocks.ts`：新增 `normalizeMarkdownText`，`parseMarkdownBlocks` 先归一。
- `apps/cli/src/tui/transcript/virtualLayout.ts`：`countMarkdownLines` 使用同一份归一文本；块留白按「上方固定、下方仅后续有内容时」计数。
- 对应测试：`messageRow`、`markdownText`、`virtualLayout`。
- 不改会话存储格式、`session_items` 写入内容、桌面端 `@answra/ui` 的排版，也不改工具输出预览的截断策略。

## 决定

### 1. 在投影层归一，不改持久化

新增 `normalizeMarkdownText(text)`：去掉首尾空行，把**围栏外**的连续空行压成一行；围栏代码块内的空行属于内容，原样保留。`parseMarkdownBlocks` 与 `countMarkdownLines` 都走它。

放投影层而不是写入层的理由：历史 transcript 已经带着这些换行，改写入只能修未来；而且 transcript 应保存模型原文，终端怎么排列是渲染决策。

### 2. 估算与渲染使用同一份归一结果

`countMarkdownLines` 先归一再做行数计算，避免「渲染时删了空行、估算时还按原始换行算」——那会让虚拟滚动为不存在的行留白。

### 3. 块留白只在后面还有内容时占行

代码块/表格的 `marginY={1}` 在 Ink 里是上方一行 + 下方一行，但最后一个块的下方留白不可见。估算改为：上方固定 1 行，下方仅当 `index < blocks.length - 1` 时再加 1 行。这样 `countMarkdownLines` 与 `render` 的行数逐项对齐，新的「估算 = 渲染行数」用例把这条钉住。

### 4. 用消息级 parity 测试压住估算与渲染

块级不变量只能证明单个 Markdown 文本的行数，证明不了 gutter、块间距和工具行。新增 `messageRow.layout.test.tsx`：在固定 `columns` 下渲染真实 `MessageRow`，其行数必须等于 `estimateMessageHeight`。两边使用同一列宽（`MarkdownColumnsContext` 与测试 stdout 都是 100），否则「相等」只是短样例行碰巧成立。

这条测试是本次缺陷的防回退主闸：`marginY` 改错、gutter 宽度改错、归一被绕过，都会在消息层以「估算 ≠ 渲染」变红，而不是等到用户看到大片空白。

## 曾考虑的替代方案

- **在 `session_items` 写入前 `trimEnd`**：舍弃。要改持久化契约，且现有历史不受益；同时会让 transcript 与模型原文不一致，排查时少了一条证据。
- **只在 `MessageRow` 里 `trimEnd`**：舍弃。用户消息、排队提示、展开的思考都通过 `MarkdownText` 渲染，逐个入口修剪会漏；投影层统一处理才只有一处规则。
- **保持估算多算一行，靠测量覆盖**：舍弃。窗口外/尚未挂载的行仍用估算，差额会以空白行形式出现；而且这类偏差没有任何测试会红。
- **把 `marginY` 改成父级 `gap`**：舍弃。语义相同但改动面更大，收益与「下方留白条件计数」相同；先修计数，等真有第二个消费者再统一布局原语。

## 后果与防回退

- 模型在正文尾部追加多少换行都不再影响行距；段落之间的空行仍保留一个，代码块和表格内的空行不变。
- 历史会话打开即正常，不需要重开会话或迁移数据。
- 若以后有人改代码块/表格的 `marginY`、改 `MessageResponse` 的 gutter 宽度、或让 `parseMarkdownBlocks` 绕过归一，`messageRow.layout.test.tsx` 的消息级「估算 = 渲染」用例会直接失败；块级偏移再由 `markdownText` 的用例补充。
- 已知未覆盖：`MessageRow` 的 1 行块间距仍按「每个内容块都加」处理；与 Claude Code 的 `addMargin` 语义一致，本次不动。

## 验证

- `markdownText.test.tsx`：尾部换行不再画成行（与 `"收尾说明"` 的帧逐字节相同）；围栏外连续空行压成一行；围栏内空行保留；CRLF 与 LF 等价；样例在固定列宽下渲染行数等于 `countMarkdownLines`。
- `messageRow.layout.test.tsx`：把「估算 = 实际渲染」钉在消息层——同一 `columns` 下，`MessageRow` 的渲染行数必须等于 `estimateMessageHeight`。覆盖模型尾部换行、文本+工具+文本、含空行的围栏代码块、表格、旧版无 parts 文本、折叠/展开的思考、用户消息共 8 个样例。这条测试同时兜住 `marginY` 与 gutter 宽度的估算漂移。
- `messageRow.test.tsx`：正文以 `\n\n\n\n\n` 结尾时，工具行仍在正文下一行 + 2（即一个空行），与无尾部换行时一致。
- `virtualLayout.test.ts`：`"段落\n\n\n\n\n"` 估 1 行、`"段落\n\n\n\n下一段"` 估 3 行、围栏样例估 5 行；表格/代码块单独成块时按实际渲染行数计。
- `pnpm --filter @answra/cli test`：81 个文件、569 个用例通过。
- `pnpm --filter @answra/cli typecheck`、`biome check`：通过。

## 修复

- `blocks.ts`：新增 `normalizeMarkdownText` 并在 `parseMarkdownBlocks` 入口调用；围栏判断收成 `FENCE_*` 常量，归一与分块共用同一套边界；换行统一按 `\r?\n` 切分，Windows 粘贴的 `\r\n` 不再残留 `\r`。
- `virtualLayout.ts`：`countMarkdownLines` 归一后计算；`MARKDOWN_BLOCK_MARGIN_LINES` 拆成上下两条，下方留白按是否有后续块计数。
