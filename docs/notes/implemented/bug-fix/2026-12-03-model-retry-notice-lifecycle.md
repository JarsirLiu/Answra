# Note：模型重试提示只保留到本轮恢复或收口

状态：已实施

## 问题

CLI 在模型网络重试期间会显示：

```
网络连接中断 · 正在重试 · 2/2
```

模型恢复输出后这条提示仍挂在 transcript 尾部；重试彻底失败后还会变成：

```
重试已结束（2/2）
```

继续常驻，直到用户发下一条消息。用户无法判断当前到底还在重试，还是已经结束，底部空间也被一条过期提示长期占用。

## 涉及范围

- 代码：
  - `packages/ui/src/app/conversationView.ts`：live 事件投影
  - `packages/ui/src/app/conversationItems.ts`：durable 条目投影与 `turn-end` 收口
  - `packages/ui/src/components/chat/{RetryNotice,conversationMessage}.tsx`：桌面重试态
  - `apps/cli/src/tui/transcript/{ModelErrorNotice,VirtualTranscript}.tsx`：CLI 尾部重试行
- 协议/持久化：不改；`retry` 仍是 `AgentLiveOnlyEvent`，不加字段、不落库
- 相关 Note：
  - [CLI 重试提示可见性](2026-11-16-cli-retry-notice-visibility.md)
  - [CLI TUI 模型错误提示](../feature/2026-11-24-cli-tui-model-error-notice.md)
  - [Agent 事件与 durable/live 通道](../../../../packages/shared/src/schema/README.md)

## 根因

- `retry` 是 live-only 事件，没有 `seq`，也不会持久化；它只描述「当前这次模型请求正在等待重试」。
- `ConversationView` 收到 `retry` 后一直保留，文本/推理/工具增量到达时只清 `error`，没有清 `retry`。
- `turn-end` 收口时，失败路径把 `retry` 改成 `{ finished: true }` 继续渲染，等于把瞬时提示伪装成 durable 记录。
- CLI 的 `ModelErrorNotice` 挂在 `TranscriptTail`，只要 `view.retry` 存在就永远出现在会话尾部。
- `providerStepRunner.ts` 只接了 `onRetry`，没有接 `retryFetch.ts` 已提供的 `onRetryResume`；UI 因此没有直接的「恢复」边界，但成功增量已经足以判断。

## 修复

- **任何成功增量直接清 `retry`**：`text-delta` / `reasoning-delta` / `tool-input-delta` / `tool-output-delta` 到达即视为模型已恢复。
- **任何 durable 条目进入投影时清 `retry`**：条目代表本轮已经推进，或 resync 读到了更新的事实。
- **新用户消息与 `turn-end` 清 `retry`**：旧提示不跨消息、不跨 Turn 残留。
- **删除 `ConversationRetry.finished`**：桌面 `RetryNotice` 与 CLI `ModelErrorNotice` 不再渲染「重试已结束」；失败原因继续由消息的 `errorText` 与 `turn-end.errorText` 表达。
- **不新增后端事件**：不把 `retry` 写进 durable，也不为 `onRetryResume` 新增 `retry-resume` 协议。

## 决定

- 重试提示的生命周期是「从 `retry` 事件到第一次成功增量或 Turn 收口」，超出这个窗口就不该存在。
- 重试次数不是用户需要长期回看的事实；真正需要保留的是 Turn 的失败原因，它已经有 durable 归因。
- CLI 与桌面共用同一套投影规则，不各自维护第二套超时或清理逻辑。

## 曾考虑的替代方案

- **把 `retry` 持久化成 session item：** 舍弃。违反 `AgentLiveOnlyEvent` 的既有边界，会让重试次数进入历史投影；重启后展示旧重试也没有行动价值。
- **新增 `retry-resume` live 事件并接 `onRetryResume`：** 舍弃。成功增量已经能可靠表示恢复；新增共享 schema、provider 接线和两端测试，收益只是把消失时机提前到「请求重新发出」，不足以抵消协议成本。
- **保留 `finished: true` 作为静态 Wi-Fi 记录：** 舍弃。它与 `turn-end.errorText` 重复，且 CLI 放在会话尾部会持续占据底部；桌面端原本也只是隐藏文本、保留图标。
- **只在 CLI 端加定时器自动隐藏：** 舍弃。桌面端同样会残留，而且定时器会把「仍在重试」误清掉。

## 后果与防回退

- 重试成功后提示立即消失，不再阻塞用户阅读模型输出。
- 重试失败后提示消失，只保留错误正文；用户仍能从错误内容判断失败原因。
- 重启或 resync 后不会恢复重试提示，这是 live-only 语义的预期结果。
- 防回退测试必须覆盖：
  - live 增量到达时同时清 `error` 与 `retry`；
  - `turn-end` 无论成功还是失败都清 `retry`；
  - CLI 不再渲染「重试已结束」。

## 验证

- `pnpm --filter @answra/ui exec vitest run test/conversationView.test.ts test/ChatPanel.test.tsx test/replyConversation.test.tsx`
- `pnpm --filter @answra/cli exec vitest run test/tui/transcript/modelErrorNotice.test.tsx test/tui/transcript/tui.transcript.test.tsx`
- `pnpm --filter @answra/ui typecheck`
- `pnpm --filter @answra/cli typecheck`
- 新增/更新用例：失败 Turn 收口清重试、live 文本恢复清重试、无错误时仍能显示重试行。
