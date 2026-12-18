# Note：对话输入区动作状态与提交生命周期

状态：已实施

## 问题

桌面对话输入区此前靠三个独立布尔值拼出按钮和禁用状态：

- `ChatFeaturePanel`：`streaming={Boolean(activeMessageId)}`、`sending={sendPending && !activeMessageId}`。
- `ChatPanel`：`submitDisabled={!draft.trim() && attachments.length === 0}`，并把 `sending` 作为 `ConversationComposer` 的 `disabled`。
- `ConversationComposer`：`showSubmit = !streaming || !submitDisabled`。

这带来四类具体问题：

1. **同一视觉权重的两个圆钮。** `18a93225` 为运行中追加消息把按钮改成停止与发送并排渲染；运行中空输入时发送按钮虽然禁用，但仍是与停止按钮同尺寸的实底圆钮，看起来像两个发送键。`8bfc84aa` 只隐藏“运行中且空草稿”的发送按钮（`!streaming || !submitDisabled`），运行中一旦有草稿，两个同等实底的深色圆钮仍会同时出现，且可用性被拿来决定可见性，是补丁而不是状态模型。
2. **停止按钮和取消事实源不一致。** 停止按钮由 `activeMessageId` 推导，实际取消按 `activeTurnId` 执行。活动 Turn 已开始但 assistant 消息尚未挂上的窗口（思考、等待首个输出）会出现有事可停却没有停止按钮。
3. **运行中提交缺少单在途约束。** `sending = sendPending && !activeMessageId` 在已有 `activeMessageId` 时恒为 `false`，运行中快速连按 Enter 或点击发送可以并发提交同一份草稿，直到 `onAccepted` 才清空草稿，产生重复 user 消息。`useConversationChat` 的 `pendingSubmits` 也按并发提交计数，而不是声明“当前草稿正在提交”。
4. **提交在途时输入框被禁用。** 空闲首发的 IPC 等待期间 `disabled={sending}` 锁住输入框；用户不能在等待接受时继续输入下一条，界面也没有清晰的“正在提交、可取消”状态。

`D:\apps\opencode` 的可借鉴点不是具体样式，而是它的结构：主按钮由 `working && blank` 推导单一切换（空草稿时是停止，有草稿时是发送），提交生命周期有自己的状态机，排队与 steer 是服务端事实而不是按钮显隐。Answra 吸收的是“显式动作状态 + 单一事实源 + 单在途提交”，没有照搬它的队列面板和文案。

## 涉及范围

- 纯视图模型：新增 `packages/ui/src/components/panels/composerAction.ts`，导出 `ComposerPhase`、`ComposerState`、`ComposerActionView`、`withComposerContent`、`resolveComposerActions`、`chatComposerPhase`、`interviewComposerPhase`。
- 输入区组件：`packages/ui/src/components/panels/ConversationComposer.tsx`、`ConversationComposer.css`。
- 按钮原语：`packages/ui/src/components/controls/SurfaceButton.tsx`、`SurfaceButton.css`、`IconButton.tsx` 新增 `outline` 描边变体与 `round` 圆形档；契约测试 `packages/ui/test/controlsContract.test.tsx` 同步覆盖。
- 面板接线：`packages/ui/src/components/panels/ChatPanel.tsx`、`packages/ui/src/app/ChatFeaturePanel.tsx`、`packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`、`packages/ui/src/interview/intake/InterviewIntakePanel.tsx`。
- 对话提交：`packages/ui/src/app/useConversationChat.ts`（普通 chat 的单在途提交与取消收口语义；Answer 既有发送语义不变）。
- 测试：`packages/ui/test/composerAction.test.ts`、`packages/ui/test/useConversationChat.test.ts`、`packages/ui/test/ConversationComposer.test.tsx`、`packages/ui/test/ChatPanel.test.tsx`、`packages/ui/test/FloatingBarApp.conversation.test.tsx`、`packages/ui/test/interview/InterviewIntakePanel.test.tsx`、`packages/ui/test/browser/composerLayout.browser.test.tsx`。
- 相关 Note：[桌面聊天运行中消息排队与下一步插入](../feature/2026-12-18-desktop-chat-steer-and-queue.md)、[Turn 内 steer 与 Turn 边界 queue 的输入收件箱](../architecture/2026-12-03-turn-steer-and-queue-inbox.md) 中关于输入区按钮与禁用态的旧描述由本 Note 取代。

## 决定

### 1. 输入区只消费一个显式状态

`ConversationComposer` 只接收判别联合 `state: ComposerState`，由纯函数计算动作视图，组件 JSX 不再自行推导按钮可见性：

```ts
export type ComposerPhase =
  | { kind: "unavailable" }
  | { kind: "idle" }
  | { kind: "submitting"; cancellable: boolean }
  | { kind: "responding" };

export type ComposerState =
  | { kind: "unavailable" }
  | { kind: "idle"; hasContent: boolean }
  | { kind: "submitting"; cancellable: boolean; hasContent: boolean }
  | { kind: "responding"; hasContent: boolean };

resolveComposerActions(state) -> {
  editorDisabled: boolean;
  submit?: { disabled: boolean; busy: boolean };
  stop?: { emphasis: "primary" | "secondary" };
}
```

| 状态 | 编辑框 | 按钮位（至多一枚） | 说明 |
| --- | --- | --- | --- |
| `unavailable` | 禁用 | 禁用发送（`aria-busy=false`） | 面试打开中、只读/不可用 |
| `idle`，无内容 | 可用 | 禁用发送 | 保留发送占位，空草稿不可点 |
| `idle`，有内容 | 可用 | **发送**（可点） | 普通发送 |
| `responding`，无内容 | 可用 | **发送**（可点） | 运行中 steer；停止让位给发送，由 Esc 承接 |
| `submitting`，`cancellable=true` | 可用 | **停止**（实底，与草稿内容无关） | 普通 chat 的 IPC 接受等待；发送被单在途约束关闭，停止是唯一动作 |
| `submitting`，`cancellable=false` | 禁用 | 禁用 busy（spinner，`aria-busy=true`） | 面试接受前等待，不暴露不可用的停止 |

关键约束：

- **单按钮切换**：输入区按钮位至多渲染一枚实底圆钮。`ComposerActionView.stop` 表示存在可取消的运行事实（活动 Turn 或在途提交），`submit` 表示可发送；`responding` 且有草稿时发送独占按钮位、停止不渲染，取消事实仍在（`stop: true`），由输入框的 **Esc** 承接（IME 预编辑中的 Esc 属于输入法，不触发停止）。空草稿运行中与在途提交期间停止占位（后者的发送被单在途约束关闭，与草稿内容无关）。
- 输入区动作按钮（加号、停止、发送）全部由 `IconButton`/`SurfaceButton` 原语渲染：`round` 圆形档定形状，`primary` 变体定实底主操作，尺寸走 `--control-*` 档（常规 md、紧凑 sm）；输入区不再维护私有的按钮样式，与回复条、语音条的停止键同一图标语言（lucide `Square` 实心填充）。
- 停止的事实只来自活动 Turn（`activeTurnId`）或可取消的提交，不再看 `activeMessageId`；`activeMessageId` 只继续用于消息流式展示和桌宠/气泡投影。
- 编辑框只在 `unavailable` 与不可取消的 `submitting` 下禁用；表单提交与 Enter 入口统一由 `resolveComposerActions` 的 `submit` 动作守卫，没有发送动作时不发 `onSubmit`。
- 停止不是隐藏能力：普通 chat 点击停止（按钮或 Esc）会递增取消代际（generation），宿主若随后接受则立即对迟到 Turn 调用 `cancelTurn` 并丢弃其结果；面试/制作分身不接受取消尚未被宿主确认的发送，所以使用不可取消的 `submitting`。

### 2. 事实由拥有它的 hook 映射，不在组件里猜

`ConversationComposer` 不引入领域字段或 IPC 知识。阶段映射收敛为纯函数，由各面板传入自己的权威事实：

- **普通聊天（`ChatFeaturePanel`）**：`chatComposerPhase({ sendPending, activeTurnId })`。`sendPending` 优先映射为 `submitting(cancellable=true)`（此时即使已有活动 Turn，也只显示可取消的主操作停止）；否则活动 Turn 映射为 `responding`；否则 `idle`。
- **面试演练/辅助与制作分身**：`interviewComposerPhase({ opening, sendPending, activeTurnId })`。`opening` 映射为 `unavailable`；`activeTurnId` 优先映射为 `responding`；仅在没有活动 Turn 的 `sendPending` 阶段映射为 `submitting(cancellable=false)`；否则 `idle`。这两个 hook 的 `sendPending` 覆盖等待整轮 outcome，不能直接把原始 `sendPending` 当作 IPC 接受阶段。
- **`hasContent` 只算一次**：`ChatPanel` 从 `draft.trim().length > 0 || attachments.length > 0` 计算，经 `withComposerContent(phase, hasContent)` 合成 `ComposerState`；附件预览纳入可发送内容，不再把“空草稿”命名为 `submitDisabled` 传给组件。
- **Answer 回复条**：继续使用 `ReplyBar`，不改动其发送/停止模型。

### 3. 提交生命周期：可编辑、保草稿、可取消、单在途

- 普通 chat 的 `submitting(cancellable=true)` 期间编辑框保持可用，用户可以继续输入下一条；`ChatFeaturePanel.send` 只在 `onAccepted` 且草稿/附件与发送快照相同时清空，输入期间产生的新草稿不会被清掉。失败时保留草稿与附件，提交状态回到 `idle` 或 `responding`。
- 同一对话同时只允许一个普通 chat 提交在进行：UI 隐藏发送入口并由表单 guard 拦截 Enter；`useConversationChat` 在 `isChatQueue` 分支以 `pendingSubmitsRef.current > 0` 拒绝第二次发送并返回 `"busy"`，不发起第二个 IPC。Answer 保留现有计数与等待语义。
- 停止在 `submitting` 和 `responding` 下都走同一个 `cancel` 入口：递增取消代际、丢弃迟到的接受结果并取消已接受的 Turn、清理本地待投递投影、取消尚未启动的 queued Turn；取消代际生效后迟到的 IPC 失败也不再渲染为发送错误。
- 发送成功后继续沿用现有待投递投影：`steered` / `queued` 在 transcript 落账前显示为 user 气泡，按 host 返回的 `messageId` / `queueId` 收口；不把 pending 写进 `view.messages`，不做状态标签。

### 4. 不做什么

- 不新增或修改 IPC、schema、Agent 收件箱、`delivery` 默认值；普通 chat 仍发 `delivery: "steer"`，team/Interview/Answer 语义不变。
- 不引入 opencode 的队列面板、拖拽重排、逐条编辑/删除/撤销，也不开放新的 queue 入口；Answra 的 `session_inbox` 已有 steer/queue 两阶段投递，桌面当前只把 `queued` 作为已接受 Turn 的本地投影，属于另一个产品功能。
- 不在组件里复制业务规则，不加 `useEffect` 同步派生状态，不引入第二份“当前运行状态”store；`ComposerState` 是每次渲染的纯投影。

## 移除内容

- 移除 `ConversationComposer` 的 `showSubmit = !streaming || !submitDisabled` 及解释视觉问题的注释。
- 移除 `ConversationComposer` 的 `streaming`、`submitDisabled`、`disabled` 三个布尔入参，改为 `state: ComposerState`；移除 `conversation-composer.is-readonly` 对按钮可见性的耦合判断，以及 `streamingStopLabel` 命名，改为 `stopLabel`。
- 移除“运行中且有草稿时两个按钮都使用实底圆钮”的样式组合，以及输入区私有的 `conversation-composer-icon-button` / `conversation-composer-submit` / `conversation-composer-stop--*` 按钮样式与自造 span 停止方块；动作按钮迁移到 `IconButton` 原语（`round` 档），实底主操作统一走 `primary` 变体（不再为停止单独用 `--ink` 底色）。
- 移除 `ComposerActionView.stop` 的 `emphasis` 主次档位与曾为并排双钮引入的 `outline` 描边变体（唯一消费者随单按钮切换消失，原语不养没人用的 API）；`stop` 简化为布尔存在性，语义是“存在可取消的运行事实”。
- 移除 `ChatFeaturePanel` / 面试面板中 `streaming={Boolean(activeMessageId)}`、`sending={sendPending && !activeMessageId}` 这类把 `activeMessageId` 与发送在途混用的映射；`ChatPanel` 不再接收 `streaming` / `sending` 布尔值，改收 `composerPhase`。
- 移除普通 chat 首次发送等待期间对编辑框的禁用（`disabled={sending}`），编辑能力只由 `unavailable` 与不可取消的 `submitting` 关闭。

## 重新引入条件

- 只有产品明确允许同一对话同时存在多条未确认提交时，才重新引入多在途提交；届时必须建立显式的提交队列和每条提交的取消凭据，不能用 `pendingSubmits > 0` 或按钮禁用代替。
- 只有产品要求输入区同时展示发送与停止、或增加队列面板/重排/编辑入口时，才重新评估双按钮布局；即使引入，也必须保持一个实底主操作和明确的次操作层级，不恢复两个同尺寸实底圆钮。
- 只有面试/制作分身也支持取消尚未被宿主确认的发送（并在 hook 内提供对应 generation 与失败回滚）时，才把它们映射为可取消的 `submitting`。

## 曾考虑的替代方案

- **运行中保留“发送主 + 停止次”的双按钮布局（含描边 ghost 次操作）。** 舍弃（2026-12-18 用户裁定）。最初的无轮廓 ghost 在实机上是发送圆钮旁一颗游离小方块；改成描边圆环后形态上正确，但用户实测仍把两个并排按钮读作“一个发送、一个暂停”的错乱并列——两个动作并排永远需要解释主次，单按钮切换（opencode 模式）让按钮位含义唯一。原方案舍弃理由（Answra 没有可见停止快捷键）由输入框 Esc 承接解决，并在空草稿运行中保留可点击的实底停止作为日常可发现的入口。
- **继续打补丁：只在运行中空草稿时隐藏发送，或把禁用发送改成浅色描边。** 舍弃。它还是把 `submitDisabled` 当可见性开关，停止按钮证据源仍是 `activeMessageId`，并发重复提交和提交期间锁输入的问题都留在原处；用户在有草稿时仍看到两个同权重按钮。
- **在 `useConversationChat` 里维护一套完整的 composer reducer / store，组件订阅它。** 舍弃。当前没有第二个消费者，权威事实已经由 snapshot、`sendPending`、`draft` 和 `attachments` 提供；再存一份 reducer 会增加同步裂缝。纯 selector 从现有事实计算动作视图已经足够可测，等 CLI/移动端需要共享同一映射时再上提。
- **把 opencode 的队列面板与 queue-machine 一起引入桌面聊天。** 舍弃。Desktop 普通 chat 只发 steer，`queued` 仅用于已封闭 Turn 的后续投影；引入重排/编辑/撤销会大幅扩大范围和新增一套本地队列协议，而当前用户问题是输入区状态和重复提交，不是队列管理。

## 后果与防回退

- 对话输入区按钮位任何时刻至多一枚实底圆钮：运行中有草稿时只有发送（停止由 Esc 承接），运行中空草稿与可取消提交中只有停止，面试打开中/不可取消提交中显示禁用发送（后者带 busy spinner）。
- 停止事实只绑定活动 Turn 或可取消提交，因此活动 Turn 已建立但 assistant 消息尚未出现时停止按钮已可见且可取消。
- 普通 chat 提交在途输入保持可编辑但只能有一条在途 IPC；快速连按 Enter 不会产生重复 user 气泡；停止取消代际后迟到的接受结果会触发 `cancelTurn` 且不进入 transcript/本地投影，草稿保留。
- 面板接线不得再以 `activeMessageId` 推导停止或禁用；新增会话输入区调用方必须传入 `ComposerPhase`，不得把覆盖整轮的 `sendPending` 直接传给共享组件或恢复 `ConversationComposer` 的布尔参数。
- 本次不改变 `delivery`、收件箱与待投递投影；若后续加入队列面板或新投递协议，应另立 Note，不要顺手改这里的状态映射。

## 验证

- 自动化验证：
  - `packages/ui/test/composerAction.test.ts`：覆盖 `resolveComposerActions` 全部分支（`unavailable`、`idle`、`responding` 单按钮让位、`submitting` 可取消/不可取消差异）、`withComposerContent` 与 chat/interview 阶段映射优先级。
  - `packages/ui/test/ConversationComposer.test.tsx`：断言按钮 `aria-label`、`disabled`、`aria-busy`、实底停止/发送变体、spinner、Enter 提交 guard、编辑框禁用状态，以及 Esc 停止（含 IME 预编辑中不触发、空闲时无 stop 不响应）。
  - `packages/ui/test/useConversationChat.test.ts`：同一 renderer 两次并发 `send` 只发起一次 IPC，第二次返回 `"busy"`，首次接受后 `sendPending` 收敛；取消在途提交后迟到的 IPC 失败不转成可见发送错误、不触发接受回调。
  - `packages/ui/test/FloatingBarApp.conversation.test.tsx`：提交在途输入可编辑、可取消且不丢草稿；输入新草稿在旧提交接受后保留；运行中空草稿只显示停止；运行中打字后发送独占按钮位、停止退场；快速连按 Enter 只发一次 IPC；活动 Turn 无 `activeMessageId` 仍显示主操作停止；停止在途提交后迟到 accepted 被 `cancelTurn` 且不留下 user 气泡；发送失败保留草稿并恢复发送按钮。
  - `packages/ui/test/ChatPanel.test.tsx`：附件计入可发送内容、`responding` 有/无草稿时的单按钮断言；`InterviewIntakePanel.test.tsx` 覆盖面试提交前锁定 busy、活动 Turn 建立后切到实底停止；`InterviewDualMode.test.tsx` 覆盖打开中/发送与模式切换不回归。
  - `packages/ui/test/browser/composerLayout.browser.test.tsx`：真实 Chromium 断言空闲→发送→仅停止→发送占位（停止退场）的按钮切换不改变底栏高度、按钮不溢出、紧凑变体 sm 档（22px）按钮可用。
- 已执行验证：
  - `pnpm --filter @answra/ui typecheck` 通过。
  - `pnpm --filter @answra/ui exec vitest run test/composerAction.test.ts test/ConversationComposer.test.tsx test/ChatPanel.test.tsx test/FloatingBarApp.conversation.test.tsx test/useConversationChat.test.ts test/interview/InterviewIntakePanel.test.tsx test/interview/InterviewDualMode.test.tsx test/tts/messageAloud.test.tsx`：8 个文件、60 项通过。
  - `pnpm --filter @answra/ui test`：114 个文件、717 项通过（含新增 `useConversationChat` 取消迟到失败回归）。
  - `pnpm --filter @answra/ui test:layout`：7 个文件、23 项通过。
  - ghost 停止改版与按钮原语迁移后的复验：`pnpm --filter @answra/ui test`（114 个文件、719 项通过，含 `controlsContract` 的 `outline`/`round` 契约与迁移后的输入区断言）、`pnpm --filter @answra/ui exec vitest run --config vitest.layout.config.ts test/browser/composerLayout.browser.test.tsx`（3 项通过）、`pnpm --filter @answra/ui typecheck`、改动文件 Biome、`pnpm tokens:check`、`pnpm architecture:check` 均通过。
  - 单按钮切换（`stop` 让位 + Esc 承接）落地后的复验：`pnpm --filter @answra/ui test`（114 个文件、720 项通过，含 Esc/IME 回归与 `outline` 变体退场后的契约收敛）、`pnpm --filter @answra/ui exec vitest run --config vitest.layout.config.ts test/browser/composerLayout.browser.test.tsx`（3 项通过）、`pnpm --filter @answra/ui typecheck`、改动文件 Biome 通过。
  - 改动文件 Biome 检查通过；`pnpm tokens:check` 通过。
- 需要的实机验证：Windows 桌面端长 Turn 中依次验证空输入、输入文字、连续按 Enter、运行中按 Esc 停止、停止后发送新消息，确认界面上始终至多一枚实底按钮、没有重复 user 气泡、草稿不丢失。
