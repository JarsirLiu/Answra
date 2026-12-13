# Note：悬浮条中间语音活动指示与面板无关的语音宿主

状态：提案

## 问题

面试语音曾经完全寄生在面试面板里：

- `useInterviewMicrophone` 与 `useTtsPlayback` 挂在 `InterviewTextChatPanel` 上。面板是条件渲染，关面板、切设置都会卸载它，采集、参考总线与朗读跟着消失。
- 悬浮条中间的 `AudioLines`（`model.ts` 的 `avatar` action）只做一件事：`openPanel("interview")`。它不承载任何真实状态，所以既当不了监听指示，也撑不住「收起面板继续面试」。

用户的要求正好相反：中间那块本来就是语音会话的位置——有声音就波动、表示有正在活动的对话；面板可以关掉，语音不能停。

## 涉及范围

- 新增 `packages/ui/src/voice/`：`contracts.ts`（`VoiceCapturePort`、`VoicePcmFrame`、`VoiceInputSignal`、`VoiceAudioCredit`）、`levels.ts`、`useVoiceCapture.ts`、`useVoiceConversation.ts`。
- 新增 `packages/ui/src/interview/voice/interviewVoicePort.ts`、`useInterviewVoice.ts`；`useInterviewMicrophone.ts` 改为薄组合，intake 继续复用。
- 新增 `packages/ui/src/app/useInterviewFeature.ts`；`FloatingBarApp`、`InterviewFeaturePanel`、`InterviewTextChatPanel` 改为消费同一份语音 handle。
- 新增 `packages/ui/src/components/floating-bar/VoiceActivity.{tsx,css}`；`FloatingBar` 增加只替换中间段的 `featureContent`。
- 收窄 `packages/ui/src/tts/useTtsPlayback.ts` 的依赖为 `TtsPlaybackSource`；`useInterviewTextChat.ts` 不再在卸载时停声。
- 测试：新增 `test/interview/VoiceSurvivesPanel.test.tsx`；`RehearsalMicrophone.test.tsx`、`useInterviewMicrophone.test.tsx` 随接口调整。
- 不涉及：`apps/agent`、`apps/desktop` 的线协议与 IPC；本轮不新增任何 agent 帧。

## 提案

### 决策

1. **语音宿主上提到窗口根**：`FloatingBarApp` 调用一次 `useInterviewFeature`，会话、子模式、采集与播放都活在这里；面板只是它的投影面。
2. **反转「关面板即停麦」**：只有显式停止、切换面试子模式/会话、离开面试模式才结束语音会话。
3. **中间段就是监听指示**：空闲时保持原入口按钮；监听中原位换成真实电平驱动的 `AudioLines` 波动，并常驻一个停止键；点波形仍然打开面试面板。
4. **不改 bar 的波形视觉**：图标、尺寸、颜色、`IconButton` 原语都不动；监听时只对 `AudioLines` 既有柱形做整体 `scaleY`（0.6 → 1.0），保留图标原本的比例，不按 path 逐个加权。
5. **面板内的东西一律不动**：48 格波形、麦克风按钮、header、清空/历史全部保留；面板供完整转写与操作，bar 供随时可见的活动指示。
6. **不做**：第二个窗口、airi 式透明 inlay、点击穿透、全局键盘钩子、宠物窗口、唤醒词。

### 状态所有权

- renderer 根 `useVoiceConversation` 是**采集/播放事实**的唯一来源：`active`、`starting`、`level`、`levels`、`reference`、`ttsFailure`。
- agent `VoiceSession` 仍是**轮次/打断/回声门控**的唯一来源；不新增 agent → renderer 的状态帧，单窗口不需要跨进程回传。
- bar 与面板读同一份 handle，不各自建 `AudioContext`、不各自订阅 TTS。

### 结构

```text
FloatingBarApp
├─ useInterviewFeature
│  ├─ useInterviewSessions          // 活动子模式 / 会话 ID / 历史分页
│  └─ useInterviewVoice
│     └─ useVoiceConversation
│        ├─ useVoiceCapture ← VoiceCapturePort ← createInterviewVoicePort(DesktopBridge)
│        └─ useTtsPlayback ← TtsPlaybackSource（同一 AudioContext 的参考总线）
├─ FloatingBar featureContent=VoiceActivity   // 只替换中间段，工作区段保留
└─ InterviewFeaturePanel → InterviewTextChatPanel(voice)
```

### 关键实现点

- `VoiceCapturePort`：`start` / `markReady` / `failCapture` / `stopSession` / `sendFrame` / `reportSignal` / `onCredit`。会话 ID 与角色在端口实现里静态绑定，采集宿主不感知领域。
- **一次采集只归一个端口**：`useVoiceCapture` 在 `start` 时把当前端口写进 `CaptureRun`，帧、回声证据与收口都写回这一份；绑定在采集中途变化时，旧 run 不会串到新会话。`start` 直接使用本次渲染的端口，不保留可被其它提交改写的 ref。
- `useInterviewMicrophone` 退化为「端口 + `useVoiceCapture`」的薄组合，制作分身的采集行为不变。
- `useTtsPlayback` 的依赖从整个 `DesktopBridge` 收窄为 `TtsPlaybackSource`（三个订阅），语音宿主因此不需要桥对象。
- **播放按会话收口**：`useTtsPlayback` 接受会话范围，只播放该会话的自动朗读，并忽略其它会话的停止与失败信号；手动朗读（`conversationId: null`）与全局停止不受限制。宿主常驻窗口根后，不会把别的会话的声音播出来。
- **绑定变化即结束旧会话**：`useInterviewVoice` 比较上一次的 `{子模式, 会话 ID}`，变化时清掉上一段的合成失败提示，先停朗读再停采集；不把同一条 `MediaStream` 静默接到另一个会话。
- **离开面试模式必须显式停**：`handleModeChange` 在 `nextMode !== "interview"` 时停止语音，避免「麦克风在录音，但中间段已经换成别的模式入口」。
- **bar 停止链路**：`voice.stop()` → 本地 TTS 立即停 + 主进程 `stopTts` → `voice-stop`；agent 侧 `VoiceSession.stop` 会取消语音发起的当前回复，不依赖面板里的 chat hook，因此面板关着也能正确打断。
- **面板卸载不再停声**：`useInterviewTextChat` 的卸载清理只作废本次 open，不再调 `onStopSpeech`；朗读由绑定生命周期收口。
- `FloatingBar` 新增 `featureContent`，只替换中间「模式功能」段。原 `featureSlot` 会把功能段与工作区段一起接管，不能复用。
- 电平仍是 worklet 每 100 ms 一帧（10 Hz），bar 用 `transition: transform 120ms linear` 平滑，不引入每帧 React 渲染。
- `INTERVIEW_INPUT_LEVEL_WINDOW` / `_GAIN` 改为领域无关的 `VOICE_LEVEL_WINDOW` / `VOICE_LEVEL_GAIN`（`voice/levels.ts`），面板与 bar 共用 `toDisplayLevel`，只有一处增益规则。

### 范围边界

「关面板不停」只覆盖演练与辅助的语音会话。制作分身（intake）的麦克风仍随面板挂载：它的用途是整理资料，不是持续会话，面板收起即释放采集是正确的。

## 模块边界

| 位置 | 职责 | 禁止 |
| --- | --- | --- |
| `packages/ui/src/voice/` | 领域无关采集（getUserMedia / AudioWorklet / 电平 / 参考总线 / credit 限流）与采播组合 | 不 import interview、不判断子模式、不决定打断 |
| `packages/ui/src/interview/voice/` | 端口映射（`interviewVoicePort`）、绑定生命周期（`useInterviewVoice`）、intake 仍用的 `useInterviewMicrophone` | 不复制采集算法 |
| `packages/ui/src/app/` | `useInterviewFeature` 根组合；bar 与面板都只做投影 | 不各自持有媒体或 TTS |
| `apps/agent/src/voice/` | 轮次、打断、回声门控 | 不拥有 renderer 媒体流 |

## 曾考虑的替代方案

- **只给 bar 加动画、不改状态来源**：舍弃。状态在面板里，面板一关就取不到真实值，动画会撒谎。
- **让面板常驻隐藏以保活 hook**：舍弃。把 UI 生命周期当状态容器，后台历史/会话副作用会一起常驻。
- **agent 反向推送 voice 状态帧**：本轮舍弃。采集在 renderer，反推会多一次往返并让 UI 滞后；将来做第二个窗口再补 IPC。
- **复用 `featureSlot` 承载语音段**：舍弃。它会连浏览器/设置/关闭一起替换掉。
- **删掉面板底部 48 格波形**：用户明确否定。面板内 UI 这次一个像素都不动；bar 的活动指示与面板波形并存，各自服务「收起时的可见性」与「展开时的完整上下文」。

## 验收标准

- 可观察结果：
  - 开麦后收起面试面板或切到设置，bar 中间 `AudioLines` 仍按真实电平波动，Windows 麦克风指示仍亮。
  - 用户说话时波动，静默时回到低基线；点停止后立即停麦、停朗读并取消当前回复，指示消失。
  - 切换子模式/会话会结束旧语音，不出现跨会话串音；离开面试模式也会停麦。
  - 空闲时中间段仍是「面试分身」入口，点击打开面板；面板内的波形与麦克风按钮保持原样。
- 自动化：
  - `test/interview/VoiceSurvivesPanel.test.tsx`：收起面板后仍监听且 bar 可见、worklet 真实电平驱动 `--voice-level`、停止键调用 `stopInterview`、切换子模式结束旧会话、离开面试模式结束会话。
  - `useInterviewMicrophone.test.tsx` 走端口路径，锁定采集时序；`RehearsalMicrophone.test.tsx` 注入假 `voice` handle，锁定面板投影行为；`useTtsPlayback.test.tsx` 校验收窄后的订阅面与会话范围（别的会话的自动朗读、停止、失败都不能穿透）。
- 实机（Windows 11 + 外放、不戴耳机）：关面板后持续监听 10 分钟不自打断；barge-in 300–400 ms 生效；首 300 ms 不丢；显式停止后系统麦克风指示熄灭。

## 风险

- 反转「关面板即停麦」是行为变化，前提是 bar 指示始终可见；离开面试模式必须停麦（已接线），不允许出现「后台录音但没有任何投影」。
- `useVoiceCapture` 的拆分是机械搬迁，仍要守住「不顺手改采集时序」；迁移锚点是既有 `useInterviewMicrophone` 用例。
- 根宿主常驻会多一个全域 TTS 订阅；已按会话范围过滤，静默时不产出请求，也不会播别的会话。
- bar 的 `scaleY` 不依赖具体 path：升级图标库只要仍是 `AudioLines` 即可，不再有 `nth-child` 权重需要复核。
- 显示增益仍是 12；如果实机觉得 24px 图标上的起伏太弱，只调 `VoiceActivity.css` 的 `0.6 + 0.4 * var(--voice-level)`，采集数据不变。
- `AudioContext` 上提后，TTS 与麦克风必须仍在同一时钟域，否则外放回声门控失效。

## 验证

- `pnpm --filter @answra/ui typecheck` 通过。
- `pnpm --filter @answra/ui test`：86 个文件 / 565 个用例通过。
- `pnpm architecture:check`、`pnpm tokens:check`、`pnpm roadmap:check` 通过。
- 尚未完成：`pnpm dev` 实机验收（外放、不戴耳机）。
