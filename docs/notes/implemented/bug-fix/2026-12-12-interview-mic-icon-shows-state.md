# Note：未监听时麦克风按钮显示关闭态

状态：已实施

## 问题

用户发现面试面板里麦克风按钮（演练底部语音条右侧、辅助与制作分身的 header）在**未监听**时显示的是普通 `Mic` 图标（无斜杠），看不出已经关闭；用户明确要求「没在监听状态，麦克风要显示关闭」。

这与 [启动中途收起面板后麦克风仍被占用](2026-12-12-interview-capture-leaks-after-unmount.md) 不同：那次是系统麦克风指示器持续亮起的真实采集泄漏；本次是面板内图标的状态表达问题，采集生命周期不变。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/interview/voice/MicrophoneButton.tsx`：新增唯一按钮实现，集中「图标=状态、label=动作、`aria-pressed`=真实状态」契约。
  - `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`：演练底部与辅助 header 两处改为使用该组件。
  - `packages/ui/src/interview/intake/InterviewIntakePanel.tsx`：制作分身 header 改为使用该组件。
  - `packages/ui/test/interview/MicrophoneButton.test.tsx`：锁定按钮契约；`RehearsalMicrophone.test.tsx`、`InterviewIntakeMicrophone.test.tsx` 保留各表面接线断言。
- UI/进程/协议/持久化表面：无变化；不改 IPC、不改采集状态机、不改 worker 协议。
- 相关 Note：[面试演练的麦克风语音输入](../feature/2026-11-28-interview-rehearsal-microphone-input.md)、[面试语音模式与角色](../feature/2026-11-29-interview-voice-mode-roles.md)。

## 根因

三处 `IconButton` 都用 `icon={microphone.active ? MicOff : Mic}`，图标表达的是**即将执行的动作**（监听中显示「停止」斜杠图标、未监听显示「开始」普通图标），而用户把图标读作**当前状态**：未监听时看到无斜杠 `Mic`，等于没有关闭反馈。`aria-pressed` 与 label 虽已正确反映状态与动作，但图标这个最显眼的视觉信号与用户预期相反。

三处独立拼装同一组 `aria-pressed`/icon/label 派生逻辑，只靠测试和文档约束一致性，任何一处反向都会重新引入缺陷。

## 修复

新增 `MicrophoneButton`，三处按钮改为使用它，按钮内部统一 `icon={active ? Mic : MicOff}`：

- 未监听（`active=false`）→ `MicOff`（带斜杠），明确表达「当前已关闭」。
- 监听中（`active=true`）→ `Mic`，表达「当前正在监听」。
- `label` 仍描述动作（「开始监听」/「停止监听（中断对话）」/「开始语音输入」/「停止语音输入」），`aria-pressed` 仍等于 `microphone.active`，点击与打断行为完全不变。
- `disabled`、`size` 由调用方按表面传入：header 默认 `sm`，演练底部语音条传 `md`。

## 决定

图标语义固定为「表达当前状态」，而不是「表达即将执行的动作」。状态、动作、可访问性三者分工：`icon` 表达状态，`aria-pressed` 等于真实 `active`，`label` 描述点击后的动作。该分工只由 `MicrophoneButton` 实现一次，演练、辅助、制作分身三处共用；新增麦克风入口必须复用该组件，不允许就地拼装 `IconButton`。

## 曾考虑的替代方案

- **保留动作语义、给未监听的 `Mic` 加灰化样式：** 舍弃。灰化在浅色/深色主题与悬浮条透明度变化下不稳定，用户仍看不到明确的「关闭」符号；`MicOff` 的斜杠是跨主题可读的关闭信号。
- **隐藏未监听时的麦克风按钮，只在监听中显示：** 舍弃。没有开始动作用户无法开麦，且会让「点击麦克风开始演练」的引导失去落点。
- **在波形下方补一行「已关闭/正在监听」文案：** 舍弃。既有的 [面试语音模式与角色](../feature/2026-11-29-interview-voice-mode-roles.md) 已决定底部音频输入框不放解说文案，波形本身才是监听反馈；再加文案会重复占位置。
- **让 bar 波形按钮承担状态显示：** 暂缓。那是 [悬浮条常驻监听指示](../../proposed/architecture/2026-12-12-floating-bar-voice-status-indicator.md) 的会话级常驻范围，需要先上提状态与麦克风宿主；本次只解决面板内已有按钮的显示问题。

## 后果与防回退

- 图标跟着真实 `active` 走；不要再改回「active 时 MicOff、未监听时 Mic」的动作语义。
- 契约只有一个实现点：新增语音入口复用 `MicrophoneButton`，不要复制 `aria-pressed`/icon/label 派生逻辑。
- 未来若把监听状态下提到共享 voice 状态，保持同一约定：拿到真实状态前不得预设开启外观。
- 本修复只改图标显示，不触碰采集生命周期；系统麦克风指示器问题须按采集泄漏类 bug 单独处理，不得用图标掩盖。

## 验证

- `pnpm --filter @answra/ui exec vitest run test/interview/MicrophoneButton.test.tsx test/interview/RehearsalMicrophone.test.tsx test/interview/InterviewIntakeMicrophone.test.tsx`：3 个测试文件、23 个用例全过。
- `MicrophoneButton.test.tsx` 锁定组件契约：关闭/监听两态的图标与 `aria-pressed`、label 只描述动作、`disabled` 拦截点击、header `sm` 与底部 `md` 的图标尺寸。
- 回归保护：`RehearsalMicrophone.test.tsx` 的空会话与辅助「开始」按钮断言 `lucide-mic-off`，演练中断键断言 `lucide-mic`；`InterviewIntakeMicrophone.test.tsx` 开始/停止按钮分别断言 `lucide-mic-off` / `lucide-mic`。
- `pnpm typecheck`、完整 `pnpm test`、`pnpm notes:check` 与 biome 全绿。
