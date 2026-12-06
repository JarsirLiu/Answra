# Note：桌面端对话内容字号统一为一套尺度

状态：已实施

## 问题

桌面端「对话」相关的字号是逐组件写出来的，同一个面板里出现 13px（回答/思考/工具头）、12.5px（表格、代码块、工具命令）、12px（用户气泡、部分工具状态）、11.5px（工具输出、文件行、摘要）、11px（复制按钮、通知）、10px（上下文提示）六档混用：

- 回答与用户消息不是同一档，同样一句话在气泡里比在回答里小；
- 工具调用头、命令、输出、文件行各写各的，展开前后字号会跳；
- 悬浮回复条、展开对话、面试对话又各自维护一套；
- 表格随内容撑到 16em 单列上限后仍然偏大，在 300px 面板里一次只能看两列。

用户要求：表格再小一点、正文字号也可以小一点，并且桌面端各种对话的字体要统一设计。

## 涉及范围

- 令牌：`packages/ui/src/styles/tokens.css` 的 `--chat-*` 区块新增对话内容字号与行高。
- 对话内容：
  - `components/chat/`：`TextResponse`、`conversation.css`（用户气泡）、`ThinkingReasoning`、`MessageProcess`、`ConnectionNotice`、`RetryNotice`、`ModelErrorNotice`、`ContextStatusNotice`、`ContextCompactionNotice`、`CompactionBoundaryCard`。
  - `components/tool-call/`：`ToolCallCard`、`toolCallContent`、`renderers/edit`、`renderers/webSearch`。
  - `components/panels/`：`ConversationComposer`、`ReplyConversationPopover`、`ReplyBar` 的对话活动行。
  - `interview/chat/chat.css`：语音提示与 TTS 失败提示。
- 测试：`packages/ui/test/conversationTypography.test.ts`（新增契约守卫）、`packages/ui/test/TextResponse.test.tsx`（表格宽度契约同步为 13em）。
- 不涉及：按钮、菜单、标签、Tab、工具提示等界面控件继续保持 `--font-*` / `--control-font-*`；CLI TUI、移动端、工作区 Markdown 预览不在本次范围；不改 IPC、transcript、持久化。

## 决定

新增一组只服务对话内容的尺度，行高与字号成对：

| 用途 | 令牌 | 字号 | 行高 |
| --- | --- | --- | --- |
| 正文：回答、思考、用户消息、工具摘要行 | `--chat-font-body` / `--chat-line-body` | 12px | 18px |
| 表格 | `--chat-font-table` / `--chat-line-table` | 11.5px | 16px |
| 代码：行内、代码块、工具输出、diff | `--chat-font-code` / `--chat-line-code` | 11px | 16.5px |
| 元信息：通知、复制按钮、语言标签、工具状态 | `--chat-font-meta` / `--chat-line-meta` | 11px | 15px |

配套规则：

- 回答标题跟随正文，用相对字号 `1.25em / 1.125em / 1.04em`，不再写死 16/14.5/13.5px。
- 表格单列上限从 16em 收到 13em，单元格内边距从 5px/10px 改为 `--space-1` / `--space-2`（4/8px），字号走 `--chat-font-table`。
- 用户气泡与回答正文同档（12px），不再比回答小一档。
- 输入框正文与对话正文同档（12px），行高复用 `--chat-line-body`；紧凑变体只覆盖行高。
- 对话活动行（悬浮条跑马灯、展开对话的活动块）统一到 `--chat-font-meta`。
- 界面控件与对话内容彻底分层：控件尺寸仍只走 `--control-*` / `--font-*`，对话内容只走 `--chat-*`。

## 曾考虑的替代方案

- **直接把 `--font-md/sm/xs` 当作对话字号：** 舍弃。那是控件标签尺度，按钮/菜单改档时会把回答正文一起带走；对话需要自己的行高与阅读节奏。
- **正文保持 13px，只缩表格：** 舍弃。用户明确要求正文字号也可以小一点，且 13px 与用户气泡 12px、工具 12.5px 仍然不统一。
- **正文再降到 11px：** 舍弃。窄面板里 11px 中文长段落阅读负担明显，11px 留给代码与元信息。
- **每个组件各留一个微调值（12.5/11.5/10.5）：** 舍弃。正是本次要消除的漂移；只保留四档。
- **通过全局缩放或 Electron zoomFactor 统一变小：** 舍弃。会把面板、按钮、间距一起缩放，不能只调整对话内容的阅读密度。
- **表格继续用 16em 上限，仅缩字号：** 舍弃。字号变小后 16em 反而更宽，实测表宽 743px；必须同时收紧列上限。

## 后果与防回退

- 回答/思考/用户气泡/工具摘要统一 12px；表格 11.5px；代码与工具输出 11px；通知与元信息 11px。
- 截图同款四列表格在 300px 面板内从 743px 收到 578px，列宽 129/150/150/150；两列短表格仍通栏、无多余滚动条。
- 新增对话内容 CSS 只能引用 `--chat-font-*` / `--chat-line-*` 或相对单位（标题 em）；`packages/ui/test/conversationTypography.test.ts` 会拦下 px 字面量和借用 `--font-*` 的写法。
- 界面控件不要为了“看起来一致”改用 `--chat-*`；反过来对话内容也不要再引用 `--font-*`，两层各自稳定。
- 机器人品牌标、状态色、间距令牌不受影响；本次没有新增颜色。
- 真实观感仍需 Windows 实机验收：重点看中文长回答、四列表格、工具输出展开、悬浮条跑马灯和面试对话提示。

## 验证

- `packages/ui/test/conversationTypography.test.ts`：8 个令牌存在；18 个对话内容 CSS 不含 `font-size: Npx`，也不引用 `--font-*`。
- `packages/ui/test/TextResponse.test.tsx`：表格横向滚动契约（max-content + 100% 下限 + 单元格封顶）通过。
- Chromium 实测（300px 容器，截图同款表格）：正文 12px/18px、表格 11.5px/16px、单列 13em、内边距 4/8px；表宽 578px，列宽 129/150/150/150。
- `pnpm tokens:check`：通过。
- `pnpm verify` 与 `pnpm notes:check`：随本次提交执行全量门禁。

## 模块边界

- `packages/ui/src/styles/tokens.css` 是对话内容字号的唯一来源；组件 CSS 只消费语义令牌。
- 对话内容尺度（`--chat-*`）与界面控件尺度（`--control-*` / `--font-*`）是两个独立层：前者决定阅读密度，后者决定控件比例，不得互相借用。
- 本次只改 renderer 呈现，不涉及 Agent 事件、transcript 条目、存储或 IPC；CLI TUI 与移动端有各自的排版系统，不跟随桌面端字号。
