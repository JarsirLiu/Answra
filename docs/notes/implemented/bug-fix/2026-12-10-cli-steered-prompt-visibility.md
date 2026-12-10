# Note：CLI steered 消息的可见性与收口

状态：已实施

## 问题

CLI 在运行中按 Enter 会把消息作为 steer 插入当前 Turn，但 TUI 收到 `steered` 后立即移除本地 prompt 投影，只弹一次“已插入当前回合，下一步生效”的通知。通知消失后，消息既不在排队区，也还没进入 transcript（steer 要等下一个 step 才落账）。模型在长工具或长思考中停留几十秒到几分钟时，用户完全看不到自己刚提交的正文，容易误以为消息丢失或重复提交。

第一版修复保留了正文，却又在正文上方加了一行状态标签、下方继续弹通知，实机出现同一条消息上下各一行同义提示（“已插入当前回合 · 下一步生效” / “已插入当前回合，下一步生效。”）。排队区只需要正文本身。

## 涉及范围

- 共享契约：`packages/shared/src/channels/conversation.ts`、`packages/shared/src/schema/remote/results.ts`
- Agent 运行时：`apps/agent/src/core/session/contracts.ts`、`scheduler.ts`、`apps/agent/src/coding/application.ts`
- CLI 投影：`apps/cli/src/tui/sessionRunQueue.ts`、`runController.ts`、`app/viewStore.ts`、`app/App.tsx`、`transcript/QueuedPrompts.tsx`
- 测试：`apps/agent/test/coding/application.test.ts`、`apps/agent/test/core/session/scheduler.test.ts`、`apps/cli/test/tui/runController.test.ts`、`apps/cli/test/tui/transcript/queuedPrompts.test.tsx`、`packages/shared/test/remoteSchema.test.ts`
- 相关 Note：[Turn 内 steer 与 Turn 边界 queue 的输入收件箱](../architecture/2026-12-03-turn-steer-and-queue-inbox.md)、[CLI 排队 prompt 可见性](./2026-11-19-cli-queued-prompt-visibility.md)

## 决定

保留 steer 的中途纠正语义，不改成 Turn 结束后的 queue。`steered` 结果携带投递后的 user 消息 id，CLI 在等待该消息落账期间继续显示本地正文；一旦 transcript 出现同一 id 的 user 消息，投影立即收口。旧版远端 host 缺少 id 时，只在 Turn 空闲后清掉投影。投影本身与 Claude Code 的排队区同形：一条普通的 user 消息气泡，没有状态标签，也不再发瞬时通知。

## 根因

`steered` 结果只带 `turnId`，TUI 没有可以等待的交付标识。`SessionRunQueue` 收到该结果后直接把队列项删除，而 steer 的 `user` 条目要等 TurnExecutor 在下一个 step 前消费收件箱才写入 transcript。两个时间点之间没有任何 UI 事实，通知条又会被下一条通知或超时清掉，于是出现“提交后什么也看不到”的窗口。

## 修复

- `TurnSubmissionResult` 的 `steered` 增加 `messageId`；它就是收件箱的 `inputId`，投递后成为 transcript 中 `user` 条目的 `itemId`。
- `ConversationSendResult` 的 `steered` 同步增加 `messageId`（远端 schema 为可选，兼容旧 host）；`CodingApplication` 原样返回。
- `SessionRunQueue` 新增本地 `steered` 投影：收到 `steered` 后不再立即删除，而是保留正文并标记 `status: "steered"`；`prompts` 同时输出排队项与 steered 项。
- `TuiRunController` 订阅 view store，在 transcript 出现同一 `messageId` 的 user 消息时调用 `settleDelivered` 收口；没有待对账项时直接返回，避免流式增量带来额外遍历。
- 旧版远端 host 不返回 `messageId` 时无法按 id 对账，`SessionRunQueue` 在 Turn 空闲后清掉这类投影，避免永久悬挂。
- `QueuedPrompts` 改成与 transcript 的 user 消息完全同形：同样的 `userMessageBackground` 气泡、`paddingX={1}`、`marginTop={1}` 和 `MarkdownText`，不显示状态标签；位置仍在 spinner 之后、输入框之前，和 Claude Code 的排队区一致。取消仍同时清空排队与 steered 投影，steered 项保存所属 `turnId`，即使没有本地等待者也能用 Esc 取消远端/提升出来的 Turn。
- 删除 steer 的瞬时通知（`reportSteered` 与 `SessionRunQueue` 的 `onSteered`）：正文气泡本身就是持续投影，再叠加一行通知会与正文重复，正是“消息上面一行、下面一行”重复提示的来源。

## 曾考虑的替代方案

- **把 CLI 改成 `delivery: "queue"`，等整轮结束再发送。** 会让用户无法在中途纠正模型（例如“别用 python，用 uv”），退化成旧的 Turn 级排队；本仓库已经为此单独实现了 steer，舍弃。
- **收到 `steered` 后继续显示到 Turn 结束，不按消息收口。** 实现简单，但 steer 通常在下一步就落进 transcript，继续显示会让同一条正文在排队区和对话区重复很久；舍弃。
- **直接把 steered 正文伪造成 transcript user 消息。** 会把尚未投递的输入伪装成历史，违反收件箱的 pending 边界，取消后还要额外擦除；舍弃。
- **只延长通知条的显示时间。** 通知是瞬态的，长 Turn 中仍会消失，也不能同时展示多条 steer；舍弃。
- **保留“已插入当前回合”状态标签，同时再发一条通知。** 实际效果是同一条正文上下各出现一行同义提示；Claude Code 的排队区只是 user 消息气泡，没有标签也没有通知，因此标签与通知都删除，只保留正文。

## 验收标准

- 运行中提交消息后，正文以 user 消息气泡的形态在输入框上方持续可见，不出现状态标签或额外通知行。
- 下一个 step 开始、user 条目进入 transcript 后，本地 steered 投影自动消失，正文由正常 transcript 接管，不重复显示。
- 连续提交多条 steer、取消 Turn、切换会话和后台会话都不残留或串台。
- 旧版远端 host 返回不带 `messageId` 的 `steered` 时，Turn 结束后投影被清理，不会永久挂起。

## 风险

- 本地投影与 durable 条目之间仍有极短时间差；收口依据是 `messageId`，不是文本或时间，避免同文重复导致误删。
- 旧版远端 host 缺少 `messageId` 时只能在 Turn 空闲后清理，期间正文会持续显示；这是兼容路径，不作为新 host 的行为。
- 投影仍只存在于进程内，退出即丢；本变更不增加跨重启恢复。

## 后果与防回退

- `steered` 的 `messageId` 是收口键；不要在 CLI 里改成按正文匹配，否则重复文本会误删或漏删。
- steered 投影不是 transcript，也不驱动模型上下文；不得把它塞进 `view.messages` 或持久化。
- `settleDelivered` 只移除 `messageId` 已出现在 user 消息里的项；`settleUnidentified` 只用于旧 host 的空闲兜底，不要把它扩展到有 `messageId` 的项。
- 收到 `steered` 时仍不创建本地 run；phase 由原 Turn 的等待者与 snapshot `activeTurnId` 决定，投影只负责可见性。
- 排队区不再表达状态：不要给 `queued` / `sending` / `steered` 加回标签或通知，正文气泡就是唯一提示；状态只用于计数与收口。

## 验证

- `apps/agent/test/coding/application.test.ts`：steer 结果包含 `messageId`，同一 Turn 的后续 step 仍能看到插入消息。
- `apps/agent/test/core/session/scheduler.test.ts`：steered 结果携带 `messageId`。
- `apps/cli/test/tui/runController.test.ts`：steered 投影在 transcript 出现对应 user 消息前保持可见，出现后清空；旧 host 缺 `messageId` 时 Turn 空闲后清空；只有 snapshot `activeTurnId` 时 Esc 仍能取消该 Turn 并清空投影。
- `apps/cli/test/tui/transcript/queuedPrompts.test.tsx`：`queued` / `sending` / `steered` 都渲染成无标签的正文气泡，空队列不渲染。
- `packages/shared/test/remoteSchema.test.ts`：远端 `steered` 结果支持带或不带 `messageId`。
- 命令：`pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/cli typecheck`、上述测试文件、`pnpm verify`。

## 实机验证

在长 Turn 中按 Enter 提交一条 steer，确认正文以 user 气泡形态持续显示在输入框上方、没有状态标签也没有通知；等下一个 step 开始后确认它出现在 transcript 且本地投影消失。长工具调用期间连续提交两条 steer，确认两条都可见、依次落账且取消后无残留。
