# Note：把模型失败原因归属到发起请求的 assistant 消息

状态：已实施

## 问题

CLI 中一次模型 API 连接超时（`Cannot connect to API: Connect Timeout Error ...`）出现在上一条用户消息下方；用户把同一条消息再发一遍后，错误又出现在新消息下方；等到模型开始回复，错误就消失了。表现像错误"粘"在最后一条用户消息上，且会自己消失。

同一个缺陷在桌面端表现为错误固定显示在对话底部，而不是失败的回复附近。

## 涉及范围

- `packages/shared/src/schema/conversation.ts`：`conversationMessageSchema` 新增 `errorText`
- `packages/shared/src/schema/session/fold.ts`：`turn-end.errorText` 折到该 Turn 最后一条 assistant 消息
- `apps/agent/src/core/transcript/store.ts`、`memoryStore.ts`、`core/session/itemRecorder.ts`：收口时把失败原因写到消息
- `packages/ui/src/app/conversationItems.ts`、`conversationView.ts`、`components/chat/conversationMessage.ts`：视图消息携带并归位错误
- `apps/cli/src/tui/transcript/MessageRow.tsx`、`Transcript.tsx`：CLI 在消息内渲染，尾注去重
- `packages/ui/src/components/panels/ChatPanel.tsx`、`ReplyConversationPopover.tsx`、`app/useConversationChat.ts`：桌面在消息内渲染，底部去重

## 根因

durable 层本来就有归属：`turn-end` 条目强制携带 `turnId`，失败原因在 `turn-end.errorText`。问题出在投影链路上：

1. `ConversationView.error` 是单个全局字符串，`settleTurn` 把 `turn-end.errorText` 拍平进去，丢掉 `turnId`；
2. 对外 `conversationMessageSchema` 与 `ConversationViewMessage` 都没有错误字段，消息无法承载失败原因；
3. `TranscriptTail` 固定把错误画在 transcript 末尾，所以它永远紧跟最后一条消息；
4. 重发消息经 snapshot 到达时，对应 durable 帧因 `seq <= view.lastSeq` 被丢弃，`appendUser` 不执行，旧错误残留；首个文本增量到达时又由 live 路径清掉，于是"回复后消失"。

补充事实：Turn 开始时 `beginSessionTurn` 就会创建 assistant 占位消息，失败时该消息被置为 `failed`，所以把错误挂到消息上不需要新增表或消息。

## 修复

- `conversationMessageSchema` 与 `ConversationViewMessage` 新增 `errorText`。
- `foldSessionItems` 从 `turn-end.errorText` 收集失败原因，只归位到该 Turn 最后一条 assistant 消息；SQLite 快照重建因此自带原因。
- `finishSessionAssistant` 增加 `errorText` 参数，失败时写入消息、成功/中断时清除旧值。
- UI 的 live `error`、durable `turn-end`、snapshot 三条路径都写入或恢复消息级 `errorText`；收口找不到 `turnId` 时回退到最后一条 assistant 消息。
- CLI 在 `MessageRow` 内、桌面在 `AssistantMessage` 后渲染错误；会话尾注在已有消息级错误时不再重复。

## 决定

1. **错误归属消息**：`conversationMessageSchema` 新增可选 `errorText`；它只描述该条 assistant 消息所属 Turn 的失败原因。
2. **durable 投影归位**：`foldSessionItems` 收集 `turn-end.errorText`，只折到该 Turn 最后一条 assistant 消息上；SQLite 从条目重建快照时自动带上，重启后仍能看到原因。
3. **内存 store 同步**：`finishSessionAssistant` 接收 `errorText`，失败时写入消息，成功或中断时清除旧的失败原因。
4. **UI 投影归位**：`ConversationViewMessage.errorText` 由 live `error` 事件、durable `turn-end`、snapshot 三条路径写入或恢复；`ConversationView.error` 保留为找不到消息时的兼容兜底。
5. **渲染按消息**：CLI 在 `MessageRow` 内渲染该消息的错误；桌面在 `AssistantMessage` 之后渲染。存在消息级错误时，`TranscriptTail`、`ChatPanel` 底部、`ReplyConversationPopover` 不再重复同一条会话级提示。
6. **目标消息的回退顺序**：`lastMessageOfTurn`（有 turnId）→ `activeMessage`（活动消息）→ 最后一条 assistant 消息（snapshot 消息不带 turnId 时）。

## 曾考虑的替代方案

- **只保留"新用户消息清全局错误"的补丁**：舍弃。它只能让旧错误消失，不能解释"为什么挂在用户消息下面"，也没有解决归属；OpenCode 等实现把错误放在 assistant message 上，说明归属才是正确模型。
- **只在 CLI 渲染层改位置**：舍弃。桌面端会继续在底部显示，两个宿主的语义分裂；而且 snapshot 契约仍不带原因，重启后依旧丢失。
- **把错误绑定到 `turnId` 但不落到消息**：舍弃。渲染仍需要一个"Turn 节点"，而当前 transcript 以消息为渲染单元；直接把原因落到消息上更贴合现有虚拟列表与气泡结构。
- **为失败 Turn 新增一条 placeholder 消息**：不需要。`beginSessionTurn` 已经创建 assistant 占位消息，只需在收口时写入原因。

## 后果与防回退

- 失败原因只属于发起请求的那条 assistant 消息：新消息、新一轮成功、滚动历史都不会把它带到别处。
- 重启/重连后，SQLite 从 `turn-end.errorText` 折回消息，失败原因仍可见。
- 不要移除 `foldSessionItems` 中的 `turnErrors` 归位；它是持久化恢复路径的唯一来源。
- 不要移除 `settleTurn` 的 `lastAssistantMessage` 回退；snapshot 消息不带 `turnId`，没有它时收口找不到消息。
- `ConversationView.error` 仍由 `useConversationChat` 用于判断 run 失败，不能直接删除；但渲染层必须优先消息级错误并去重。
- 既有测试 `keeps the failure text through the settling snapshot` 仍是边界：同一消息集合的快照刷新不能清掉失败原因。

## 验证

- `packages/shared`：`sessionItems.test.ts` 22 个通过，含"失败原因归位到最后一条 assistant 消息"与"成功 Turn 不残留"。
- `packages/ui`：`conversationView.test.ts` 30 个、`ChatPanel.test.tsx` 8 个、`replyConversation.test.tsx` 通过；含 snapshot 恢复消息级错误、live 错误归位、桌面只渲染一次。
- `apps/cli`：`messageRow.test.tsx` 3 个通过；含消息内渲染错误与尾注不重复。
- `apps/agent`：`test/core/transcript` + `test/core/session` 21 个文件、161 个测试通过。
- 四个包 `tsc --noEmit` 通过。
