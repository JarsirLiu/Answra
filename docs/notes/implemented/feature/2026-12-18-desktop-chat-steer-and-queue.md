# Note：桌面聊天运行中消息排队与下一步插入

状态：已实施

## 问题

桌面聊天在回复流式输出期间只显示停止按钮，没有可点击的发送按钮，用户无法在 Turn 结束前继续提交消息；后端 `ConversationApplication` 也没有传入 `delivery: "steer"`，即使绕过 UI 提交，新消息也会等当前 Turn 完整收口后才作为新 Turn 启动（Turn 级排队），而 CLI coding 已经支持在下一个 step 前把新消息插入当前上下文。

## 涉及范围

- Agent：`apps/agent/src/conversation/application.ts`（普通用户提交传入 `delivery: "steer"`，返回完整 `ConversationSendResult`）
- UI：`packages/ui/src/app/useConversationChat.ts`、`packages/ui/src/app/ChatFeaturePanel.tsx`、`packages/ui/src/app/FloatingBarApp.tsx`、`packages/ui/src/components/panels/ChatPanel.tsx`、`packages/ui/src/components/panels/ConversationComposer.tsx`
- 测试：`apps/agent/test/conversation/application.test.ts`、`packages/ui/test/FloatingBarApp.conversation.test.tsx`
- 相关 Note：[Turn 内 steer 与 Turn 边界 queue 的输入收件箱](../architecture/2026-12-03-turn-steer-and-queue-inbox.md)、[CLI steered 消息的可见性与收口](../bug-fix/2026-12-10-cli-steered-prompt-visibility.md)、[对话输入区动作状态与提交生命周期](../simplification/2026-12-18-conversation-composer-action-state.md)

## 决定

- 普通聊天（非 team）提交在活动 Turn 未封闭时走 `delivery: "steer"`：消息进入收件箱，由 TurnExecutor 在下一个 step 开始前写入 transcript 并进入模型请求；Turn 已封闭或空闲时按普通新 Turn 启动/排队。团队消息与 Interview/Answer 保持原有语义。
- 桌面发送不再等待整轮结束才返回：`steered` / `queued` 在 host 接受后立即结束发送调用，活动状态以 snapshot/frame 为准；`started` 先 reconcile 返回快照再结束。
- 聊天运行中同时保留停止按钮和发送入口，输入框保持可编辑；按钮主次、提交在途状态与输入区禁用由 [对话输入区动作状态与提交生命周期](../simplification/2026-12-18-conversation-composer-action-state.md) 的显式 `ComposerState` 统一决定：运行中空草稿只显示主操作停止，有草稿时发送为主操作、停止降级为 ghost 次操作，提交在途保持可编辑且只允许一条在途提交；发送被接受且草稿未变才清空本次草稿，不会在回复结束时清掉用户正在输入的下一条草稿。
- `steered` / `queued` 在 transcript 落账前以普通 user 消息气泡显示在消息流末尾（无状态标签），分别按 host 返回的 `messageId` / `queueId` 在对应 user 条目出现后收口；旧 host 的 steered 缺 `messageId` 时在 Turn 空闲后清掉。
- 停止回复时取消活动 Turn、清理该会话本地待投递投影，并对尚未启动的 queued 队列项调用 `cancelTurn(queueId)`；正在取消的 Turn 不再接受新的 steer。

## 影响表面

- 桌面聊天提交在途时输入框保持可编辑但隐藏发送入口（只显示主操作停止），接受成功后才清空未改动的草稿；回复运行中可继续依次提交多条消息（同一时刻只允许一条在途提交），消息以 user 气泡持续可见直到进入 transcript。
- 同一 Turn 的对话时间线可能出现 user/assistant 交错（旧回复 → 用户插入 → 新回复），与 CLI steer 语义一致。
- steer 只改变桌面普通聊天的投递方式；Answer 回复条与 Interview/team 的投递协议保持不变，它们的输入区动作状态见 [对话输入区动作状态与提交生命周期](../simplification/2026-12-18-conversation-composer-action-state.md)。

## 曾考虑的替代方案

- **只在 UI 打开 `delivery: "queue"`，等整轮结束再发下一条：** 舍弃。用户明确要求像 CLI 一样在下一个 step 前插入，Turn 级排队仍是旧体验。
- **只放开发送按钮，继续等待 `waitForConversationQueue` 再完成 UI send：** 舍弃。会让发送 Promise 与整轮状态绑定，并发发送时共享 `sendPending`/草稿清理状态互相覆盖，也无法在运行中马上看到消息。
- **把本地待投递消息直接塞进 `view.messages` 或持久化：** 舍弃。投影不是 transcript，取消后不能留痕；按 `messageId` 与真实 user 条目对账，同一套投影同时覆盖 steered 与 queued。
- **把待投递消息附加状态标签/通知：** 舍弃。CLI 已验证普通 user 气泡本身就是唯一提示，标签会与 transcript 重复。

## 后果与防回退

- 聊天 `send` 对 `started/steered/queued` 只负责接受与本地投影，不再等待整轮收口；模型失败由 transcript 的 `turn-end` 错误呈现，IPC 拒绝仍由发送调用抛出。
- 取消必须同时清理本地投影并取消 queued `queueId`；不能只取消 snapshot 的 `activeTurnId`，否则已接受但尚未启动的排队消息会继续运行。
- 待投递投影只能按 host 返回的 id 收口，不要改成按正文匹配；不要把它写进 `view.messages` 或持久化。
- `ConversationApplication` 的 steer 仅用于无 `teamId` 的普通 chat 提交；team、Interview、Answer 不得默认继承。
- 运行中发送不会重置当前思考计时/活动隐藏状态（仅空闲新轮重置）；停止/取消后用户仍可继续发送新消息。

## 验收标准

- 回复流式输出期间输入区存在发送按钮，提交后草稿清空、正文以 user 气泡显示；下一个 step 后该消息出现在 transcript 且本地气泡不重复。
- Turn 已封闭时的排队消息在当前 Turn 结束后进入 transcript；停止回复会取消活动 Turn 和 queued 队列项。
- 自动化验证：`apps/agent/test/conversation/application.test.ts` 覆盖活动 Turn 中第二条 chat 消息返回 `steered`、下一步模型请求包含新消息、最终 transcript 为 user/assistant/user/assistant；`packages/ui/test/FloatingBarApp.conversation.test.tsx` 覆盖运行中发送与停止、`steered` 本地气泡出现与按 `messageId` 收口、草稿清空；`packages/ui/test/ConversationComposer.test.tsx` 与 `packages/ui/test/composerAction.test.ts` 覆盖输入区显式动作状态表与主次按钮约束（详见对话输入区动作状态 Note）。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/conversation/application.test.ts`：23 项通过。
- `pnpm --filter @answra/ui exec vitest run test/FloatingBarApp.conversation.test.tsx test/FloatingBarApp.answer.test.tsx test/FloatingBarApp.answerRounds.test.tsx test/FloatingBarApp.pet.test.tsx test/ChatPanel.test.tsx test/useConversationView.test.tsx test/petView.test.ts`：7 个文件、66 项通过。
- `pnpm --filter @answra/agent typecheck` 与 `pnpm --filter @answra/ui typecheck` 通过；改动文件 Biome 检查通过。
- 需要的实机验证：在桌面聊天长 Turn 中连续发送多条消息，确认下一条在下一个 step 进入上下文、本地气泡不重复，并确认停止回复清掉待投递消息。
