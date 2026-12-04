# UI 投影

本文件回答：谁消费帧、怎么折叠、游标规则、工具怎么展示。

## 宿主消费

| 宿主 | 消费方式 | 现状 |
| --- | --- | --- |
| desktop renderer | `useConversationView` → `foldConversationFrame` / `overlayLiveFrame` | 已接；live 无批处理 |
| CLI TUI | `tui/app/viewStore.ts` → 同一 fold | 已接；live 16ms 批 + 队列上限 |
| remote host | 转发 `SessionFrame` 与 `read-frames` | 已接；不做投影 |
| mobile | Phase 0 骨架 | 未消费帧 |

共享实现：`packages/ui/src/app/conversationView.ts`（`applyConversationSnapshot`、`foldConversationFrame`、`overlayLiveFrame`）与 `packages/ui/src/tool-presentation`。

## 游标规则（两处一致）

- durable：帧只装 `session-item`；`seq === lastSeq + 1` 才折叠，`seq <= lastSeq` 丢弃；出现缺口置 resync，整段 `readAfter(lastSeq)` 重读。
- snapshot：用 `lastSeq` 防 stale；切换会话 reset；断链 abort 所有等待者。
- live：只覆盖当前消息的增量（含 `retry` / `error` 提示），不推进 `lastSeq`；正文与终态由 `text` / `turn-end` 条目定稿。
- 失败原因归属消息：`turn-end.errorText` 由 `foldSessionItems` 折到该 Turn 最后一条 assistant 消息的 `errorText`；live `error` 同样写到 `frame.messageId`。`ConversationView.error` 只是找不到消息时的兼容兜底，渲染层优先消息级错误并去重。
- 会话级状态（活动 Turn、用量、压缩）只从 snapshot 读；没有 durable 状态帧。

## 工具展示

`@answra/ui/tool-presentation` 是唯一适配层，CLI 与 desktop 共用，不各自解析工具输出；连续 read/search/list 折叠也在该层。联网工具用独立 `web` 折叠类别（动作仍是 `fetch` / `search`），不与本地 Grep/Read 的 `search` / `read` 折叠组混在一起，也不参与 `grouped_tool_use`。工具 part 的 `durationMs` 来自 `tool-execution-finished`，WebFetch 的状态与字节数来自工具的结构化输出；没有来源时不显示时长，不估算。失败 part 保留 `output`：UI 用它展示命令输出与退出码，模型投影对同一 part 使用 `error-text`。

桌面端 `ChatPanel` 在完成态把整轮过程折进 `MessageProcess` 摘要（`MessageTimeline` 的 `full | folded` 模型）：只在“完成 + 有工具 + 有最终非空正文”时保留最后一段正文，摘要计数仍取 `tool-presentation` 的 `category`。回复条悬浮窗（`ReplyConversationPopover`）走 `activities` 另一套投影，不折叠；两套消息模型收敛前不要复制折叠规则。

## 反面清单

- 不要在组件里自己算「运行中/失败」；用 `isToolRunning` / `isToolFailed`。
- 不要为每个 live delta 重建整棵视图（CLI 已用批处理，renderer 待补）。
- 不要复制第二套 fold；新增宿主应复用 `@answra/ui/conversation-view`。

相关：`events.md`、`state.md`、`tools.md`。
