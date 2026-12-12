# Note：悬浮条常驻语音监听指示与会话级语音宿主

状态：提案

## 问题

用户提出：悬浮条中间的波形按钮（`AudioLines`，产品定位是「功能条」入口）希望做成「正在监听」的动态形式，用来表明语音正在监听；并问打开设置等面板会不会关闭监听、能否合理做到。用户明确「架构有约束，就别强行做」，本轮先立 Note 评审范围，暂不改代码。

代码事实（调研结论）：

- 悬浮条波形按钮是 `packages/ui/src/model.ts:44-48` 的 `avatar` action，点击只 `openPanel("interview")`，不是麦克风开关；`FeatureActions.tsx:21-24` 的 `aria-pressed` / `is-active` 只给 chat 入口，波形按钮没有任何监听态接线。
- 「正在监听」真相只存在于 `useInterviewMicrophone` 的局部 React state（`useInterviewMicrophone.ts:118-126` 的 `active`/`levels`）；`packages/shared/src/bridge.ts` 没有状态订阅通道，常驻的 bar 拿不到真实值。
- 面试面板是条件渲染（`FloatingBarApp.tsx:361-367`）：切到设置（`:393`）或关闭面板会卸载 `InterviewFeaturePanel`，`useInterviewMicrophone` 卸载即 `stop()`（`useInterviewMicrophone.ts:514-520`），停麦且 active 消失。TTS 回声参考总线也由该 hook 的 `AudioContext` 提供（`InterviewTextChatPanel.tsx:84-89`）。
- 因此单独给 bar 加动画会制造没有事实来源的假状态，且一旦打开设置立刻失真，违反「关闭面板必须真正停麦、UI 不能谎称仍在监听」的既有约束。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/app/FloatingBarApp.tsx`（常驻根）与 `packages/ui/src/components/floating-bar/{FeatureActions.tsx,FloatingBar.css}`（波形按钮与动画）
  - `packages/ui/src/model.ts`（`avatar` action 语义）
  - `packages/ui/src/interview/voice/useInterviewMicrophone.ts`（采集与状态所有权）
  - `packages/ui/src/tts/useTtsPlayback.ts` 与 `createReferenceOutput`（回声参考总线）
  - `packages/shared/src/bridge.ts`（新增 voice 状态通道）
  - `apps/agent/src/voice/`（状态唯一 writer）、`apps/agent/src/worker/protocol.ts`（voice 状态帧）
  - `apps/desktop/src/main/agent/agentWorkerHost.ts`（帧投影到 renderer）
- UI/进程/协议/持久化表面：renderer ↔ main ↔ worker 三端；无持久化变更。
- 相关 Note：
  - [第二阶段：常驻语音能力](2026-12-12-phase-b-resident-voice-companion.md)
  - [可复用语音对话机制](2026-12-12-reusable-voice-conversation.md)

## 提案

先解决事实来源与生命周期，再做动画；不允许先做动画后补状态。分三阶段，每阶段独立可验证：

### 1. 语音状态上提为会话级事实（不做全局常驻）

- 在 `packages/shared/src/bridge.ts` 新增 voice 状态通道，携带 `sessionId`/`conversationId`、输入态 `idle | listening | settling | submitting`、输出态 `silent | generating | speaking`、`active` 与可选电平。
- `apps/agent/src/voice/session.ts` 的 `VoiceSession` 是状态唯一 writer；worker `voice-*` 协议补状态帧（与既有 `voice-event` 同通道）；desktop worker host 投影到 renderer。
- `useInterviewMicrophone` 退为薄封装，不再持有 active 真相；面板内底部波形改为订阅共享状态。

### 2. 麦克风与 TTS 参考总线移到常驻宿主

- 把采集实例（MediaStream + AudioContext + reference bus）挂到 `FloatingBarApp` 根（主窗口常驻、永远挂载），面板只发命令与订阅状态。
- TTS 的 `createReferenceOutput` 依赖麦克风 `AudioContext` 的参考总线；上提后必须保证 TTS 仍接到同一条参考总线，否则回声门控失效、外放自打断。
- 会话结束或用户显式停止才停麦；切设置、关面板不再停麦（反转「麦克风由活动会话面板持有、关闭即停」的旧决策）。
- 必须处理：面板不在时如何打断（bar 波形按钮点击或全局键盘），以及监听状态在哪里显示。
- 权限申请仍在用户手势内；bar 只投影状态与发命令，不直接申请麦克风。

### 3. bar 动态指示

- 波形按钮保留「面试分身入口」语义，增加由共享状态驱动的监听动画（波形呼吸/脉冲），仅在真实 `active`/`listening` 时出现。
- 遵守 UI 原语：不新增按钮原语、不改 `SurfaceButton`/`IconButton` 用法；既有 chat 入口的 `aria-pressed` 语义不动，监听态用独立的可访问标签表达，避免语义冲突。
- 仍不做：宠物模式、唤醒词、闲置点击穿透；抓屏保护继续 `stealth-only`。
- 语音仍按活动会话归属，不做跨会话常驻监听。

## 模块边界

- 状态所有权：voice 输入/输出状态只由 agent `VoiceSession` 写入；renderer 不推演状态，只消费投影。
- 媒体流所有权：MediaStream / AudioContext / reference bus 由常驻根持有，面板不持有；面板卸载不得停麦。
- 协议：worker 以 `voice-*` 为正帧，`interview-*` 保留兼容别名；状态帧走同一通道，不新开第二套事件。
- 平台边界：bar 只做 UI 投影与命令转发；麦克风权限、TTS 凭证、平台能力仍在既有 main/renderer 边界内，不下放到 bar 组件。

## 需用户确认的决策（未定不写代码）

1. 是否接受反转旧决策「关闭面板即停麦」，改为切设置/关面板仍持续监听（会话结束或显式停止才停）。
2. 麦克风与 TTS 参考总线是否上提到 `FloatingBarApp` 常驻根；若不上提，bar 指示无法常驻，只能退回阶段 1。
3. 面板不在时如何打断：bar 波形按钮点击、全局键盘，还是两者都要。
4. bar 波形按钮保留「面试分身入口」语义并叠加监听动画，是否接受这种语义叠加；若不接受，需另设专用指示位。

## 曾考虑的替代方案

- **只在 bar 加动态波形动画，不改状态来源**：舍弃。bar 拿不到真实监听状态，切面板就停麦，动画会变成假状态；与「UI 不能谎称仍在监听」及面板泄漏类 bug 复盘直接冲突。
- **只上提状态、仍保持切面板即停麦**：作为阶段 1 保留，但单独不满足常驻诉求——切设置时指示会消失，不作为最终形态。
- **让面试面板自己持有 bar 指示（bar 反向读面板 state）**：舍弃。面板条件渲染会被卸载，常驻 bar 反向依赖面板会造成生命周期倒置与状态竞态。
- **新建全局 voice store 由 bar 直接驱动麦克风**：舍弃。会把媒体流所有权放进 UI 组件，重现面板卸载泄漏类 bug；共享 store 只放状态事实，不放媒体流。
- **直接做宠物窗口常驻语音（第二阶段原提案）**：本轮暂缓。用户还没想好宠物形态；先把会话级常驻语音与 bar 指示做对，宠物未来复用同一状态通道。

## 验收标准

- 可观察结果：
  - 在面试面板开麦后切到设置或关闭面板，Windows 麦克风指示仍亮；bar 波形按钮显示持续监听动态。
  - 用户显式停止或会话结束，指示立即消失、麦克风资源释放。
  - 朗读中插话仍 300–400ms 内停声、首 300ms 保留；切面板不影响回声门控。
- 自动化验证：
  - shared/renderer：voice 状态通道在会话级挂载/卸载时的转发与清理。
  - UI：bar 指示只在真实 active 时出现；切面板不停麦、显式停止释放资源；面板与 bar 投影一致。
  - agent/worker：voice 状态帧与既有 `voice-event` 的时序；面板卸载不触发 stop。
- 实机验证：Windows 11 + 外放扬声器、不戴耳机，切设置/关面板后持续监听 10 分钟不自打断；显式停止后 Windows 麦克风指示熄灭。

## 风险

- 反转「关闭面板即停麦」是用户行为变化，必须评审确认；本 Note 只是提案，评审通过前不改代码。
- 麦克风与 TTS 参考总线上提是跨模块改动；参考总线一旦断开，回声门控失效并导致外放自打断，必须实机验证。
- bar 波形按钮当前是导航入口，叠加监听态可能造成语义混淆；需要明确视觉与可访问性区分，避免用户误以为点它会停麦。
- 常驻监听会增加云端 ASR 误唤醒费用；沿用本地 VAD + 按 utterance 开 ASR，不改成流式常传。
- 若评审后认为常驻监听不值得，最小可交付是阶段 1（真实状态上提、仍切面板停麦），但那不满足「切设置仍监听」的产品诉求。
