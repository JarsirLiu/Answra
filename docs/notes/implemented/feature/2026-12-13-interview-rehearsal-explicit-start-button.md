# Note：演练进入改为显式开始按钮，确认后才开麦与请求模型

状态：已实施

## 问题

从资料整理页点「进入演练」后，对话区立刻出现模型开场白和工作过程记录，用户还没准备好就被面试官追问。用户反馈：「进入演练，对话区域来一个开始面试演练的按钮，用户点击，就开始监听语音，模型开始进入演练。不要进来直接进行，用户容易懵逼。」

根因是「进入阶段」和「开始会话」被绑在同一个动作里：`useInterviewFeature.startRehearsal()` 停采集、写阶段事实之后直接 `beginInterviewRehearsal()`，面板挂载前开场 Turn 就已经提交。之前为了避免「面板挂载太晚丢掉开场快照」，还特意把面板挂载排在 begin 之后，进一步把开场固化成进门副作用。

## 涉及范围

- `packages/ui/src/app/useInterviewSessions.ts`：拆开「新建空会话」与「提交开场」，前者只建会话并返回 ID，后者由调用方显式调用。
- `packages/ui/src/app/useInterviewFeature.ts`：进入演练只暂存 handoff，新增 `beginRehearsal` 与 `beginningRehearsal` 状态。
- `packages/ui/src/app/InterviewFeaturePanel.tsx`：接线新动作，面板等空会话建好再挂载。
- `packages/ui/src/interview/voice/useInterviewVoice.ts`：暴露 `start()`，让面板能在用户手势内显式开麦。
- `packages/ui/src/interview/chat/useInterviewTextChat.ts`：暴露 `applyBegin()`，把 begin 返回的快照折叠进视图。
- `packages/ui/src/components/panels/ChatPanel.tsx`：新增 `emptyState` 插槽，空会话时在消息流中央渲染。
- `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`、`chat.css`：空会话按钮与点击接线。
- 测试：`packages/ui/test/interview/RehearsalStartButton.test.tsx`（新增）、`useInterviewSessions.test.tsx`、`InterviewOnboardingPanel.test.tsx`、`RehearsalMicrophone.test.tsx` 及两个 intake voice mock。
- 相关 Note：[演练改为显式开场](../bug-fix/2026-12-04-interview-explicit-rehearsal-begin-and-clear-identity.md)、[面板异步挂载竞态](../testing/2026-11-29-interview-panel-async-mount-race.md)。

## 决定

1. **进入演练不再请求模型、不再开麦**：只停上一段采集、写 `wizard.json` 阶段事实、新建一条空会话并选中。
2. **用户确认是唯一开始点**：空会话的对话区中央显示「开始面试演练」按钮；点击后同时启动麦克风并提交开场 Turn。
3. **开麦必须在按钮手势内发起**：按钮 handler 先同步调用 `voice.start()`，再 `await` 模型 begin。`getUserMedia` 与宿主会话申请都在 `start()` 的第一个 `await` 之前，晚于手势会被浏览器拒绝。
4. **快照显式折叠**：begin 在面板挂载之后发生，返回的快照由 `chat.applyBegin()` 主动折叠，不依赖事件订阅恰好在 begin 之后建立。
5. **交接重点绑定到会话**：intake→演练的 handoff 暂存为 `{ conversationId, handoff }`，只在同一会话被显式开始时消费；换会话或换模式后作废。
6. **失败保留按钮**：开场失败时停掉刚开的空监听、显示原因、按钮保留可重试，不回退阶段。
7. **辅助模式不变**：继续用文字输入框 + header 麦克风，按钮只出现在演练空会话。

## 影响表面

- 用户行为：从资料页进入演练后看到空对话区与「开始面试演练」按钮；点击后麦克风开始监听、面试官立刻开口，按钮消失。进门不再出现思考中或开场白。
- 协议：无新增频道；沿用 `interview-rehearsal-begin` 与语音采集频道，只改变调用时机。
- 持久化：仍是一条新演练会话；handoff 只进开场模型请求，不写 transcript。
- 模块边界：窗口根持有阶段、会话与 handoff；面板持有按钮与手势内开麦；Agent 仍只负责开场 Turn 的领域语义。

## 曾考虑的替代方案

- **进门时直接开场、按钮只开麦**：舍弃。用户抱怨的正是「进门就调用模型」，把按钮降级为纯开麦不解决问题。
- **保留面板挂载前 begin，只把快照缓存到面板挂载后应用**：舍弃。阶段切换本身就让面板晚于 begin，任何「先挂载再读」的时序改动都会重新丢开场；把 begin 移出进入路径才能根治。
- **按钮只提交 begin，麦克风仍由底部波形按钮单独开**：舍弃。用户要的是一次点击同时开始监听与回答，拆成两步仍会让人懵。
- **在渲染层用 `messages.length` 推演「是否已开始」并自动补 begin**：舍弃。推演状态没有显式来源，且会在历史恢复、失败重试时误触发模型。

## 后果与防回退

- 进入演练后 `beginInterviewRehearsal` 必须保持未调用；只有按钮点击才能调用。`startNewRehearsal` 不得再顺手 begin。
- `voice.start()` 必须在按钮 handler 的同步段调用；把它移到 `await onBeginRehearsal()` 之后会脱离用户手势，麦克风权限会被浏览器拒绝。
- `beginRehearsal` 不操作麦克风，麦克风由面板负责；两层职责不能合并，否则辅助模式也会被迫开麦。
- 按钮显示条件只能读显式事实（消息数、活动 Turn、采集状态、begin 状态），不能用计时器或视觉行为推断。
- handoff 必须按会话 ID 绑定，开场成功后才清空；失败重试仍带着它，否则旧场次的交接说明会丢失或污染下一场演练的开场。
- 面板 `emptyState` 是通用插槽，`ChatPanel` 不注入任何业务含义；按钮语义留在面试域。

## 验证

- `packages/ui/test/interview/RehearsalStartButton.test.tsx`：
  - 空会话显示按钮，begin 与 `voice.start()` 均未调用。
  - 点击后 `voice.start()` 先于 begin 调用，开场消息出现且按钮消失。
  - 开场失败时显示错误、停掉采集、按钮保留可重试。
  - 已有消息的会话不再显示按钮。
- `useInterviewSessions.test.tsx`：进入只建新空会话、不 begin；显式 begin 按会话转发 handoff。
- `InterviewOnboardingPanel.test.tsx`：从资料页进入演练不 begin，点对话区按钮才 begin 并显示开场；失败不回退阶段。
- `RehearsalMicrophone.test.tsx` 与双模式用例保持通过。
- `@answra/ui` 全量测试与全仓 typecheck 通过；真实设备上的「进门不思考、点按钮同时开麦与开场」仍需用户实机验收。
