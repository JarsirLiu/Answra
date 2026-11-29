# Note：移除对话正文末尾的流式光标

状态：已实施

## 问题

流式回复期间，正文最后一段末尾会显示一个黑色竖条（输出光标）。回复完成后它有时仍留在末尾，看起来像一段没删掉的字符。用户明确表示不需要这个元素，要求完全去掉。

## 涉及范围

- `packages/ui/src/components/chat/TextResponse.tsx`、`TextResponse.module.css`：移除 `caret` 属性与 `::after` 光标
- `packages/ui/src/components/chat/MessageTimeline.tsx`、`AssistantMessage.tsx`：移除 caret 透传
- `packages/ui/src/components/panels/ChatPanel.tsx`、`ReplyConversationPopover.tsx`：移除 caret 计算与传入
- `packages/ui/test/`：新增「流式消息不渲染光标」的断言
- 相关 Note：[思维链折叠与完成态光标](../bug-fix/2026-10-12-reasoning-collapse-and-finished-caret.md)、[统一会话视图投影](../architecture/2026-11-06-unified-conversation-view-projection.md)

## 决定

彻底移除流式光标，不做「仅在真正流式时显示」的修正。这是对 2026-10-12 Note 的显式产品决定覆盖：那条 Note 要求完成后移除光标，本轮进一步判定连流式期间也不需要。

## 移除内容

- `TextResponse.module.css` 的 `.prose[data-caret] > :last-child::after` 规则、`caret-blink` 关键帧与 `prefers-reduced-motion` 覆盖。
- `TextResponse` 的 `caret` prop 与 `data-caret` 属性。
- `MessageTimeline`、`AssistantMessage` 的 `caret` prop 及其计算；`MessageTimeline` 不再为光标计算最后一个文本段下标。
- `ChatPanel` 与 `ReplyConversationPopover` 的 caret 表达式，以及后者只服务光标的 `hasStreamingText()`。

## 重新引入条件

只有当产品重新确认需要「正在输出」的视觉提示，并给出明确的展示规则（出现时机、完成态移除、与停止按钮的关系）时，才通过新 Note 恢复；不能因为「以前就有」直接回退。若只是想修复残留不消失，优先修状态同步而不是把光标加回来。

## 曾考虑的替代方案

- **保留光标，只把 ChatPanel 的判定改成同时要求 `activeMessageId`：** 舍弃。能解决残留，但用户明确表示不需要这个元素；`ReplyConversationPopover` 已经是这种判定，仍无法让面板符合新要求。
- **只删 CSS 规则、保留 prop 透传：** 舍弃。会留下一套没有消费者的死代码，后续维护者无法判断它是残留还是待恢复能力。
- **用 spinner/省略号替代光标：** 舍弃。正文流式中已有 live 增量本身作为反馈，额外的输出指示会重复。

## 后果与防回退

- 所有 surface（对话面板、回复条浮层、面试文本会话）的 assistant 正文末尾都不再有黑色竖条。
- 流式状态仍可通过停止按钮、思考指示与逐字增量识别；移除光标不改变消息状态或事件契约。
- 2026-10-12 Note 中「完成后必须移除光标」的回归保护随之失效；本 Note 替代它成为当前事实来源。

## 验证

- `packages/ui/test/TextResponse.test.tsx`：渲染正文后不存在 `data-caret` 元素。
- `packages/ui/test/ChatPanel.test.tsx`：流式消息与完成消息都不渲染任何光标标记。
- `pnpm --filter @answra/ui` 测试、改动文件 biome、`pnpm notes:check`；提交前 `pnpm verify`。

## 风险

- 用户可能只想去掉「完成后残留」而保留流式期间提示；本 Note 按「完全不需要」执行，若需恢复须走上面的重新引入条件。
- CSS 伪元素在 jsdom 中无法直接断言；测试以 DOM 属性缺失作为代理，真实视觉需实机确认。
