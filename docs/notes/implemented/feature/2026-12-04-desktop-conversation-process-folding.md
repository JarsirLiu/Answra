# Note：桌面端对话折叠已完成轮次的工具过程

状态：已实施

## 问题

桌面端 `ChatPanel` 的 assistant 消息按事件顺序逐行渲染 reasoning 和每一次工具调用。通用对话与 coding 场景会连续读文件、搜索、改文件、跑命令，一条长任务在最终回复前铺出几十行过程；历史会话回看时，过程比回答更显眼，用户要滚很久才能看到最后一段回复。

用户真正需要默认看到的是最终回复；过程只在排查“改了什么 / 哪一步失败 / 命令输出是什么”时才有价值。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/chat/MessageTimeline.tsx`：完成态分段、`full | folded` 判别联合与折叠决策。
  - `packages/ui/src/components/chat/MessageProcess.tsx` + `.module.css`：一行摘要与可展开过程容器。
  - `packages/ui/src/components/chat/processSummary.ts`：按 `@answra/ui/tool-presentation` 的 `ToolCategory` 统计过程，不解析工具输出。
  - `packages/ui/src/components/chat/AssistantMessage.tsx`：复制/朗读文本与可见回复保持一致。
  - `packages/ui/src/components/chat/ThinkingReasoning.tsx`：思考块只由用户单独点开，不随过程展开自动展开。
  - 测试：`packages/ui/test/MessageTimeline.test.tsx`、`processSummary.test.ts`、`AssistantMessage.test.tsx`。
- UI/进程/协议/持久化表面：仅 desktop renderer 的 `ChatPanel` 消息流；`SessionItem`、帧、SQLite、CLI TUI、mobile 不变。
- 相关 Note：
  - [思考过程折叠摘要](./2026-10-26-thinking-collapsed-summary.md)
  - [工具调用输入流式反馈](./2026-11-10-tool-call-input-streaming-feedback.md)

## 决定

完成态（`thinking === false && streaming === false`）的 assistant 消息：

- 若过程里至少有一个工具调用，只把**最后一段非空正文**留在时间线上；reasoning、工具卡片、中间正文全部收进一行“工作过程”摘要。
- 摘要按固定顺序显示：`14 步 · 读取 8 · 搜索 3 · 修改 2 · 命令 1`；有失败时追加红色 `1 步失败`，有中断时追加 `1 步中断`。计数只来自 `presentToolCall()` 的 `category`，不解析工具输出。
- 默认收起；点击摘要行展开，恢复完整事件顺序与工具卡片细节。
- 运行中（思考或流式输出）不折叠，继续显示实时过程；用户能看到当前跑到哪一步。
- 没有最终正文的完成消息（例如只跑了工具就失败）不折叠，避免把失败过程藏起来。
- 纯思考消息（没有工具）不折叠，继续由 `ThinkingReasoning` 自己收起，避免嵌套两层折叠。
- 过程展开后，内部思考块仍保持收起，只显示“已思考 N 秒”；需要看思维链时再单独点开，避免一次点击铺开大段过程文本。
- 复制/朗读只使用最终回复文本，与屏幕上可见的正文一致。
- 折叠决策返回判别联合 `{ kind: "full" } | { kind: "folded"; processSegments; finalText }`，`folded` 必须携带最终正文，调用方不再判断 `folded && finalText`。
- 完成消息的 `parts` 引用稳定，折叠模型与摘要用 `useMemo` 按 `parts` 缓存；流式消息每个 chunk 只重算当前这一条，不重复扫描历史。
- 摘要按钮的可访问名称复述完整计数（如“工作过程：14 步 · 读取 8 · 1 步失败，展开”），避免 `aria-label` 把计数从读屏内容里抹掉。

明确不做：

- 不删除历史消息、工具调用或事件；折叠只是渲染层默认值。
- 不改变 `ConversationMessagePart`、`SessionItem`、帧协议或持久化格式。
- 不在 `ChatPanel` 里另写折叠逻辑；决策只留在 `MessageTimeline`。
- 不按工具名或输出文本猜测类别；类别由 `tool-presentation` 统一判定。
- 不把过程折叠状态写入持久化；重新打开历史会话默认收起。
- 本轮不覆盖回复条悬浮窗：`ReplyConversationPopover` 走 `content`/`reasoning` + `activities` 的另一套投影，仍全量渲染，避免把折叠规则同时塞进两套消息模型；如需一致体验另立 Note。

## 影响表面

| 表面 | 变化 |
| --- | --- |
| 桌面对话消息流 | 完成态默认只显示“工作过程”摘要 + 最终回复；展开后恢复完整时间线 |
| 复制/朗读 | 只复制/朗读最终回复，不再包含被折叠的中间叙述 |
| 思考块 | 有工具时随过程一起收起；过程展开后思考块仍收起，可单独点开 |
| 回复条悬浮窗 | 不变：仍按 `activities` 全量渲染，不折叠 |
| CLI TUI / mobile / 协议 / 持久化 | 无变化 |

## 曾考虑的替代方案

- **只折叠工具行，保留所有正文段落：** 舍弃。长任务里的“我先看一下…”同样占屏，且用户明确只需要最后一段回复。
- **把过程放到右侧抽屉或独立“过程”视图：** 舍弃。改动面大，失去“一眼看到改了哪些文件、哪条命令失败”的能力；当前只需要降低默认占用。
- **过程展开时顺带展开思考块：** 舍弃。思考正文通常最长，展开过程后立刻铺满屏幕，反而挡住工具步骤与最终回复；需要时单独点开更可控。
- **按类别折叠（连续 read/search 合成一行）：** 舍弃。行数仍随 edit/run 增长，且与 CLI 现有分组重复；桌面端需要的是“整轮收起”。
- **直接删除或截断历史工具记录：** 舍弃。会丢失排查信息，且需要改持久化；折叠保留完整数据。
- **在摘要条隐藏失败、不标红：** 舍弃。失败信息被完全藏住会让用户误以为一切正常；标红但不自动展开，兼顾简洁与可发现性。

## 后果与防回退

- 折叠只发生在渲染层，不删除历史消息、工具调用或事件；`ConversationMessagePart`、`SessionItem`、帧协议和持久化格式保持原样。
- 完成消息默认收起，重新打开历史会话也是收起；展开状态不持久化，这是有意接受的行为。
- 复制/朗读只取最终正文；过程展开后仍可单独复制代码块或命令输出。
- 折叠前提是“完成态 + 有工具 + 有最终非空正文”；不要放宽成“有工具就折叠”，否则会藏住失败轮或把中间叙述误当成最终回复。
- 摘要类别必须继续走 `presentToolCall().category`；不要按工具名或输出文本另写判定。
- `ReplyConversationPopover` 仍走 `activities` 全量渲染；若要统一体验，必须先把两套消息投影收敛，不能把 `MessageProcess` 直接塞进回复条。
- 完成消息的 `parts` 引用稳定是 `useMemo` 生效的前提；如果未来投影在每次事件里重建所有消息的 `parts`，折叠摘要会退回每次重算。
- 过程展开后思考块必须保持收起：`ThinkingReasoning` 不再接收 `defaultOpen`，任何把过程展开与思考展开绑定的改动都会让 `MessageTimeline` 的防回退测试失败。
- 摘要按钮的可访问名称必须包含完整计数；只用 `aria-label="切换工作过程"` 会让读屏用户丢失失败/中断信息。

## 验证

- 自动化验证（已执行）：
  - `pnpm --filter @answra/ui test`：66 个测试文件、487 项通过。
  - `pnpm --filter @answra/ui typecheck`、`biome check`、`pnpm tokens:check`、`pnpm notes:check` 通过。
  - `MessageTimeline` 覆盖：完成态折叠、展开、流式不折叠、无最终正文不折叠、纯思考不折叠、空白正文不折叠、失败/中断计数、展开工作过程后思考仍收起并可单独点开、摘要可访问名称。
  - `processSummary` 覆盖：类别固定顺序、失败/拒绝/中断拆分。
  - `AssistantMessage` 覆盖：复制文本只包含最终回复。
- 实机验证：尚未在 Windows 11 桌面端实机确认摘要行、展开和流式中状态；发布前补测：跑一条包含多次 Read/Grep/Edit/RunCommand 的对话，确认完成后只剩摘要 + 最终回复，展开顺序正确，失败步骤标红且不自动展开。
