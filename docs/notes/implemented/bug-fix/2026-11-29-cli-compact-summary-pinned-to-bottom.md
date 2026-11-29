# Note：CLI 压缩摘要被钉在 transcript 底部

状态：已实施

## 问题

CLI 自动压缩后，`Compact summary (ctrl+o to expand)` 一直显示在 transcript 最底部、`Deliberating…` spinner 上方；同一个长工具回合里它不会随着后续工具调用上移。Claude Code 的压缩摘要是压缩时刻追加的独立条目，后续消息排在它之后，因此摘要停留在压缩点并随对话增长相对上移。

调查 Claude Code 源码时还发现展示分类漂移：Claude Code 的自动压缩与完整手动 `/compact` 都走 `compactConversation` 的 **default 分支**（普通模式只显示 `✻ Conversation compacted (ctrl+o for history)`，摘要正文只在 `ctrl+o` 详细 transcript 中显示，标题为 `Conversation summarized to free up context`）；`summarizeMetadata` 分支只属于消息选择器的“Summarize from here / up to here”局部压缩，Answra 并没有该能力。当前实现把带指令的手动压缩误接到 metadata 分支，自动压缩又停留在旧文案。本次一并纠正。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/context/compaction/`：检查点创建时记录边界锚点侧。
  - `apps/agent/src/core/transcript/`：检查点持久化与快照边界投影透传锚点侧。
  - `packages/shared/src/schema/status.ts`：`ContextCompactionBoundary` 增加展示用锚点侧。
  - `apps/cli/src/tui/app/viewStore.ts`、`apps/cli/src/tui/transcript/`：TUI 按锚点侧把边界插到消息之前或之后。
  - `packages/ui/src/components/chat/compactionBoundaries.ts`：桌面边界卡沿用同一锚点侧，避免两端漂移。
- UI/进程/协议/持久化表面：
  - 新增字段只影响展示顺序，不改变摘要正文、模型上下文投影或 checkpoint 的 `throughMessageId` 语义。
  - 旧 checkpoint / 旧 snapshot 没有该字段时按 `after` 处理，保持原行为。
- 相关 Note：
  - [手动压缩的自定义摘要指令与摘要展示](../feature/2026-11-14-manual-compaction-instructions-and-summary.md)
  - [Codex 对齐的 token 驱动压缩](../architecture/2026-11-20-codex-aligned-token-driven-compaction.md)

## 根因

`createCheckpoint()` 以“最后一条被摘要消息”作为 `throughMessageId`。自动压缩发生在模型请求前、工具循环仍在执行时，这条消息正是当前仍在流式追加 parts 的 assistant 消息；TurnExecutor 在同一 Turn 内复用同一个 `messageId`，工具调用和结果都写进这条消息，因此它始终是 transcript 最后一项。CLI 的 `mergeCompactionBoundaries()` 严格把边界插到 `afterMessageId` 之后，边界就成了最后一个 transcript item，紧挨 spinner。同一 Turn 多次压缩会产生多个 checkpoint，全部堆叠在同一位置；锚点不在视图内时的末尾兜底也会产生相同观感。

## 决定

- 位置由压缩时刻的显式事实决定，不在渲染时推断；`throughMessageId` 的模型语义不变，只额外携带展示用锚点侧。
- CLI 压缩展示以当前 Claude Code 源码为准：自动压缩与完整手动 `/compact` 同属 default 分支，metadata 分支只属于我们没有的局部压缩。
- 本次只改 CLI/TUI 展示与必需的共享/持久化透传；桌面边界卡的既有展示语义不动。

## 修复

1. `ContextCheckpoint` 增加可选 `anchorSide: "after" | "before"`：当被摘要的最后一条消息就是快照里的 `activeMessageId` 时记为 `before`，否则记为 `after`。压缩核心不因此改变摘要范围或模型投影。
2. `ContextCompactor` 从已加载快照带入 `activeMessageId`；checkpoint 持久化 schema 与 `ContextCompactionBoundary` 快照 schema 同步透传该字段。
3. CLI 与桌面的边界合并把 `before` 边界插到锚点消息之前，`after` 边界保持插到之后；未知锚点仍追加到末尾，缺省按 `after`。
4. 不再把“边界一定在锚点消息之后”写死在展示层，锚点侧由压缩时刻的显式事实决定。
5. CLI 压缩展示全面对齐当前 Claude Code：自动压缩与手动 `/compact` 统一走 default 分支——普通模式只显示 boundary 行，`ctrl+o` 详细 transcript 显示 `Conversation summarized to free up context` 与摘要正文；不再因 `instructions` 切到 `Summarized conversation` / 条数 / `Context` 的 metadata 分支。该分支只属于我们没有的局部压缩，因此不实现。
6. 桌面边界卡不在本次 TUI 对齐范围内，继续沿用既有 Note 的展示语义；共享字段仅做透传，不改变桌面行为。

## 曾考虑的替代方案

- **把 `throughMessageId` 改成当前回合之前的消息**：舍弃。`messagesAfterCheckpoint()` 用它决定模型投影尾段，改动会改变压缩后送入模型的上下文，违背既有的 token 驱动压缩决定。
- **只在 CLI 根据当前 `activeMessageId` 临时改插入位置**：舍弃。回合结束后 `activeMessageId` 清空，边界会跳回消息之后；重启后也会丢失事实，产生两次不同展示。
- **让 CLI 截断压缩前历史、完全照搬 Claude Code 的内存重置**：舍弃。Answra 使用 alternate screen 保留 scrollback，重置历史会丢掉用户可回溯的上下文，超出本次缺陷范围。
- **保留旧的 `Compact summary` / `Summarized conversation` 文案映射**：舍弃。Claude Code 已把自动压缩标题改为 `Conversation summarized to free up context`，而 `Summarized conversation` 属于我们没有的局部压缩；继续沿用会让用户误以为发生了 partial compact。既有 Note 的映射是基于早期源码的近似，本次以当前源码为准修订。
- **metadata 分支继续由 `instructions` 触发**：舍弃。指令是一次性摘要偏好，不是局部压缩的方向与保留区间；把两者绑定会错误显示 `Summarized N messages up to this point`。

## 后果与防回退

- 自动压缩边界现在出现在仍在进行的 assistant 消息之前；该消息中压缩前的部分会显示在摘要之后，这是用消息级锚点近似“消息内部压缩点”的有意取舍，仍优于钉在底部。
- `anchorSide` 只由压缩核心写入，展示层不得自行推断；删除任一端的透传都会让自动压缩再次贴底。
- 手动压缩与已结束回合的压缩继续走 `after`，不能把所有边界统一改成 `before`。
- 旧会话没有该字段，必须继续按 `after` 回放，不能因缺字段而崩溃或改变历史顺序。

## 验证

- `apps/agent/test/core/context/compact.test.ts`：活跃消息上压缩写入 `anchorSide: "before"`，已完成消息上压缩写入 `after`。
- `apps/agent/test/core/transcript/contextState.test.ts`、`store.test.ts`：边界投影与持久化往返保留 `anchorSide`。
- `apps/cli/test/tui/app/viewStore.test.ts`：快照映射透传 `anchorSide`，旧快照仍生成 `after`。
- `apps/cli/test/tui/app/tui.compaction.test.tsx`：活跃消息锚定的边界渲染在 assistant 正文之前，而不是 spinner 上方的最后一项；自动与带指令的手动压缩在普通模式都只显示 boundary 行，`ctrl+o` 后都显示 default 分支标题与正文，不出现 `Summarized conversation` / 条数 / `Context`。
- `apps/cli/test/tui/transcript/virtualLayout.test.ts`：折叠/展开高度不再随 `instructions` 变化。
- `packages/ui/test/compactionBoundaries.test.ts`：桌面端 `before` 插到锚点消息之前、`after` 插到之后，缺省与未知锚点行为不变。
- 自动化验证：`pnpm verify` 全绿。
