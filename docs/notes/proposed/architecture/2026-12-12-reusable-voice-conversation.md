# Note：可复用语音对话机制（输入、打断与实时朗读）

状态：提案

## 问题

面试演练已经具备持续采集、VAD、ASR、turn 结算、自动回复和逐帧 TTS：`host.ts` 把 assistant 的 `text-delta` 实时转成 `tts-speak`，桌面 `TtsService` 收到第一帧就进入 `sentence-pipeline` 合成，不是等整段回复写完再读。真正缺的是三件事：

1. **开口即打断没有接线。** `InterviewReplyLoop` 只在 ASR turn 结算后取消当前回复；用户开口到 turn 确认之间，模型和 TTS 仍在继续。`InterviewVadPipeline` 已有 `onSpeechActivity` 观察口，但 `InterviewRuntime` 没有透传，宿主也没有消费。
2. **这套能力被写死在 interview/rehearsal。** TTS 投影在 `host.ts` 里按 `interviewRoles.get(sessionId) === "rehearsal"` 过滤；采集、VAD、ASR、turn 与回复循环都放在 `interview/` 下。辅助、普通对话、会议若也要语音对话，只能复制一条链路，或者把 interview 当公共模块反向依赖。
3. **外放场景没有回声处理。** 演练是“持续监听 + 朗读同时进行”，AI 自己的声音可能触发 VAD，造成自打断；更严重时会被 ASR 转成用户消息，形成自问自答。把“戴耳机”当产品要求不可接受；桌面助手必须默认支持外放双讲。

本 Note 要回答：如何把“语音对话”做成一个可复用能力，模式只提供策略与回复适配器；以及开口打断、外放回声、实时朗读和 pre-roll 的边界。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/voice/`（目标新增）：语音会话状态机、回声门控、回复朗读投影。
  - `apps/agent/src/interview/{audio,vad,transcription,turns,runtime}.ts`：提升为与模式无关的语音输入管线。
  - `apps/agent/src/interview/reply/loop.ts`、`apps/agent/src/interview/tts/rehearsalSpeech.ts`：提升为通用 `VoiceReplyLoop` 与 `SpeechProjector`。
  - `apps/agent/src/host.ts`：组合根，按模式注入 `VoiceTarget`，不再硬编码 rehearsal。
  - `apps/desktop/src/main/tts/*`、`packages/ui/src/tts/useTtsPlayback.ts`、`packages/ui/src/interview/voice/useInterviewMicrophone.ts`：播放参考信号、回声评分、通用麦克风适配。
- 进程/协议表面：
  - 第一阶段不改 worker 线协议；第二阶段增加通用 `voice-*` 命令/帧与 `VoiceChannels`，`interview-*` 保留薄别名直到迁移完成。
  - `TtsSpeakIntent` 继续复用，不新增 TTS provider 协议。
  - 不新增持久化表，不改 `sessions.sqlite` 结构。
- 相关 Note：
  - [面试语音运行时模块边界](../../implemented/architecture/2026-10-19-interview-runtime-module-boundaries.md)
  - [面试语音不打断辅助回答](../../implemented/bug-fix/2026-11-08-interview-voice-does-not-interrupt-reply.md)
  - [演练自动朗读改为逐帧增量](../../implemented/bug-fix/2026-11-29-rehearsal-tts-streaming-delta.md)
  - [candidate 语音对话的自动回复与开口打断](../../implemented/feature/2026-11-03-interview-candidate-voice-reply-loop.md)
  - [面试演练 TTS](../feature/2026-11-27-interview-rehearsal-tts.md)
  - [麦克风音频处理约束](../../implemented/process/2026-10-22-microphone-audio-processing-constraints.md)

## 提案

### 1. 能力层与模式适配器分离

不新增“语音模式”枚举，也不让每个模式各写一套采集/打断/朗读。目标是：

```text
desktop / CLI 宿主
  ├─ 麦克风 PCM、TTS 播放、设备与回声事实
  │        │ PCM frames / echoScore        ▲ tts-speak / tts-stopped
  ▼        ▼                               │
Agent voice capability
  ├─ VoiceInput：PCM → VAD → ASR → utterance → settled turn
  ├─ VoiceSession：输入/输出状态机、开口打断、回声门控、bargeEpoch
  ├─ SpeechProjector：live text-delta → TTS intent，按回复布防/收口
  │        │ VoiceTarget port
  ▼        ▼
模式适配器：interview rehearsal / assist / conversation / meeting
```

`VoiceSession` 不认识 interview 或 conversation，只依赖：

```ts
interface VoiceTarget {
  readonly conversationId: string;
  readonly policy: VoicePolicy;

  /** 把已结算的语音轮写成用户消息，并启动回复；实现方决定 append/start 的顺序。 */
  submitUserTurn(text: string, turns: readonly SettledTurn[]): Promise<{ turnId: string }>;
  cancelReply(turnId: string): void;
  waitForReply(turnId: string): Promise<TurnOutcome>;
  onError(stage: "append" | "reply", error: unknown): void;
}
```

- 演练/辅助的 target 内部走 `InterviewApplication.appendUserTurn/startReply/cancel/waitForTurn`。
- 普通对话的 target 内部走 `ConversationApplication.enqueue/cancelTurn/waitForTurn`。
- 会议 target 只实现 `submitUserTurn` 为 no-op，`policy.autoReply = false`。

这样新增模式 = 新增一个 target + 一行策略，不复制 VAD/ASR/打断/朗读。

### 2. 单一会话状态机

语音会话按一次音频运行（`sessionId`）创建，绑定一个持久 `conversationId`。停止或重启创建新会话，旧会话的迟到事件一律丢弃。输入与输出是两条独立状态，不合成一个 `thinking/speaking`：

```text
input:  idle | listening | settling | submitting
output: silent | generating | speaking
```

核心事件：

```ts
capture-ready   { echoCancellation }
speech-started  { source, utteranceId, atSample, echoScore }
speech-ended    { source, utteranceId, atSample }
turn-settled    { turns, text }
reply-started   { turnId }
reply-finished  { turnId, outcome }
stop
```

`VoiceSession` 维护 `bargeEpoch`：每次打断递增；`turn-settled` 捕获当时的 epoch，启动回复后若 epoch 已变化，迟到 Turn 立即取消或丢弃，不能复活。

### 3. 开口打断的固定顺序

```text
VAD speech-started（candidate）
  1. 用最近窗口的 echoScore 判断：接受 / 抑制 / 再确认
  2. 接受时立即 abort 当前回复的 TTS（tts-speak aborted）
     → desktop 取消还在飞的合成请求
     → renderer 清空音频队列 + 当前 clip 短淡出
  3. 立即 cancel 当前模型 Turn
  4. 不停止 audio ingress / VAD / ASR / settler
  5. 这一句继续分段、识别、settle，再启动下一条回复
```

两个关键约束：

- **先停朗读，再取消模型。** 如果先取消模型，虽然 `turn-end` 也会触发 abort，但要等 Turn 落账，用户会多听到一截。
- **不能等打断完成再开始录音。** `VadSegmenter` 在收到 `speech-started` 时，已经用 `VAD_PRE_ROLL_MS = 300ms` 的环形缓冲把 chunk 从 onset 前打开；打断不会丢用户开头几个字。这是比 airi “先 reserve capture 再 interrupt”更简单的地方。
- 打断后仍在飞的 `text-delta` 和 TTS 回调由 `SpeechProjector` 直接丢弃，不能补读。

当前中断延迟由 `VAD_MIN_SPEECH_MS = 250ms`、16ms hop 和 100ms 帧决定，约 300–400ms 才能确认“用户真的开口”。这是防咳嗽/噪声误打断的代价，先保留，后续用真实样本校准。

### 4. 外放回声处理（不要求耳机）

外放是默认场景。系统知道 AI 正在播放什么，因此用“已知参考信号 + 双讲检测”解决，不把问题推给用户。

1. **播放参考。**
   - `useTtsPlayback` 的每个 clip 仍用 `<audio>`，但通过 `createMediaElementSource` 接入与麦克风共享的 `AudioContext`。
   - 播放信号一路进 `destination` 让用户听到，另一路进参考总线，接到麦克风 worklet 的第二个输入。
   - 麦克风与 TTS 参考在同一时钟域，能逐窗对齐。

2. **双讲检测。**
   - `pcmFrameProcessor.js` 从单输入改为双输入：输入 0 是麦克风，输入 1 是 TTS 参考。
   - 每 10–20ms 计算参考与麦克风的短时归一化互相关（在 0–80ms 延迟范围搜索最大值）和残差能量。
   - 每 100ms 输出 `echoScore`（0..1）：高表示麦克风当前主要被 AI 自己的声音解释，低表示可能有人在说话。
   - 如果系统 AEC 已生效，残差干净，`echoScore` 自然低；如果 AEC 没生效，相关性和残差会把自回声抓出来。

3. **Agent 侧门控（与 AEC 是否生效无关）。**
   - 门控只读三个事实：`micEnergy`、`echoScore`、输出是否正在播放。
   - `micEnergy` 低 → 判为底噪/残留：不打断，丢弃该 utterance。
   - `echoScore` 高 → 判为自回声：不打断，并把这一整句 utterance 从 ASR/turn 里丢掉。
   - `echoScore` 低且 `micEnergy` 足够 → 认定用户开口，立即打断。
   - 介于两者之间 → 要求连续两个语音窗确认，代价约 100–200ms；确认失败则抑制该 utterance。
   - 被抑制的 utterance 必须在 `assembler.registerSegment` 和 `transcription.handleSegment` 之前丢弃，不能进入 turn，也不能只靠 ASR 后再过滤。
   - `getSettings().echoCancellation` **只作为诊断与阈值微调**，不作为“能不能打断”的前提：AEC 开、AEC 关、AEC 声称开了但实际没开，三种情况都走同一条判断。

   `echoScore` 用最小二乘估计回声增益，而不是依赖固定音量：

   ```text
   gain       = (mic · refDelay) / (refDelay · refDelay)
   echoEnergy = gain² × refDelayEnergy
   echoScore  = clamp(echoEnergy / micEnergy, 0, 1)
   ```

   设备增益、扬声器音量、麦克风灵敏度都已被 `gain` 吸收，不需要按机器调阈值。

4. **ASR 后的最后一道保险。**
   - `SpeechProjector` 保留最近一段助手朗读文本。
   - 用户 turn settle 后，如果文本与刚朗读内容高度重叠，直接丢弃，绝不形成自问自答。
   - 这一层不负责“打断”，只负责兜底。

5. **产品约束。**
   - 不要求耳机，不把半双工当默认。
   - 最多提供“增强回声抑制”设置，给极端混响/大音量外放使用，默认自动。
   - 验收必须在**外放、不戴耳机**条件下完成。

### 5. 实时朗读投影

- 继续消费 live 通道的 `text-delta`，不等 assistant 消息收口。
- `VoiceSession` 在回复启动后“布防”：只朗读该会话当前回复产生的增量；按 `messageId` 归并，`sequence` 在会话 + 消息内递增。
- `final` 只关流、不追加文本；`aborted` 只关流、不朗读缓冲尾巴。
- 打断时对当前回复所有未关闭的消息发 `aborted`，桌面 `TtsService.abortUtterance` 会 abort 合成并广播 `stopped`，renderer 同步清队列。
- 手动朗读 `speakTts` 保持独立，不进入自动朗读的布防状态。

### 6. 模式策略

策略显式配置，不靠会话 ID 前缀猜：

| 模式 | autoReply | bargeIn | cancelModel | speakReplies | echoGate |
| --- | --- | --- | --- | --- | --- |
| `rehearsal` | 是 | `onset` | 是 | 是 | 是 |
| `assist` | 是 | `settled` | settle 时取消 | 否 | 否 |
| `conversation` | 是 | `onset` | 是 | 是 | 是 |
| `meeting` | 否 | `off` | 否 | 否 | 是 |

`assist` 保持现有产品语义：面试官说话不直接打断建议，等 ASR turn 确认后再取消并回复。`rehearsal` 和 `conversation` 才启用开口即打断。这修正了 [面试语音不打断辅助回答](../../implemented/bug-fix/2026-11-08-interview-voice-does-not-interrupt-reply.md) 中“VAD 不能直接取消回复”的全局结论：不是禁止，而是由模式策略显式选择。

### 7. 协议与 UI

- 第一阶段不改 worker 线协议：继续用 `interview-start/stop`、`InterviewPcmFrame` 和 `tts-speak`，只把内部编排换成 `VoiceSession`。
- 第二阶段增加通用命令/帧：`voice-start`、`voice-stop`、`voice-capture-ready`、`voice-capture-failed`、`voice-audio-frame`、`voice-audio-credit`、`voice-input-signal`、`voice-output-state`。`interview-*` 先保留薄别名，迁移完成后再删。
- `packages/shared/src/channels/voice.ts` 只放 renderer/main 的 IPC 契约；VAD/ASR/provider 类型仍留在 agent。
- `packages/ui/src/voice/useVoiceConversation.ts` 统一组合麦克风、播放、播放状态和回声信号；现有 `useInterviewMicrophone` 改成它的薄封装。
- renderer 只提供事实（`echoScore`、`echoCancellation`、播放状态），不决定“是否打断”或“是否忽略”，策略留在 agent。

### 8. 迁移顺序

1. **Phase A：只改演练，不动线协议。**
   - `InterviewVadPipeline.onSpeechActivity` 透传到 `VoiceSession`。
   - 实现 onset 打断：abort TTS → cancel reply → 继续 ASR。
   - TTS 投影从 host 的 rehearsal 硬编码移到通用 `SpeechProjector`。
   - 加外放回声评分、门控与 suppressed utterance。
   - 验收：外放时 AI 说话，用户插话 300–400ms 内停声；首字不丢；无自问自答。
2. **Phase B：通用化。**
   - 媒体管线从 `interview/` 提升到 `voice/input/`。
   - 增加 `voice-*` 协议；`interview-*` 保持别名。
   - 普通对话接 `conversation` target + 语音开关。
3. **Phase C：扩展。**
   - `assist` 显式使用 `settled` 策略。
   - `meeting` 使用 `off + 不回复`，只做听写/提示。
   - team/handoff、多 Bot 语音另立提案，不塞进本次。

### 不做什么

- 不做语音到语音端到端模型；继续用 VAD/ASR/LLM/TTS 级联。
- 不做每模式独立语音管线。
- 不把“戴耳机”或“朗读时停止监听”作为默认产品要求。
- 不引入通用插件/DI 框架，也不把 `VoiceSession` 做成多领域万能 service。
- 不改持久化结构，不新增会话表。
- 第一阶段不支持 team/handoff 或多 Bot 语音。

## 实施进展（2026-12-12）

Phase A 的链路已落地：

- **agent 侧**：`voice/policy.ts` 按模式给出 `onset` / `settled` / `off`；`voice/echoGate.ts` 只读 `micEnergy`、`echoScore`、`noiseFloor`；`host.ts` 固定“先 abort TTS → 再 cancel Turn → 采集/VAD/ASR 不动”，并把自回声 utterance 在进入 assembler/transcription 前丢弃。
- **采集侧**：`pcmFrameProcessor.js` 改为双输入（输入 0 麦克风、输入 1 TTS 参考），在 0–100 ms 延迟内搜索最小二乘对齐，每 100 ms 上报 `echo`；`useInterviewMicrophone` 暴露参考总线、转发 `reportInterviewInputSignal`，只记录一次 `getSettings().echoCancellation`，不把它当门控前提。
- **播放侧**：`useTtsPlayback` 通过 `createMediaElementSource` 把每个 clip 接入与麦克风共享的参考总线，播放结束或停止时 disconnect；没有参考总线时仍回退到裸媒体元素输出。
- **测试**：worklet 双输入回声评分、`echoGate` 分支、`useTtsPlayback` 参考接线/断开、`useInterviewMicrophone` 证据上报均已覆盖。

尚未完成：真实外放设备（Windows 11 + 普通扬声器、不戴耳机）的阈值校准，以及“朗读中插话 300–400 ms 停声、首字不丢、连续 10 分钟无自打断/自回复”验收。在该验收完成前，本 Note 保持提案状态。

## 模块边界

- `apps/agent/src/voice/`：只放与模式无关的语音会话、输入管线、回声门控和朗读投影；不 import `interview`、`conversation`、`bots` 或具体 Application。
- `apps/agent/src/host.ts`：唯一组合根，按显式模式注入 `VoiceTarget`；不承载 VAD/ASR/打断算法。
- `apps/agent/src/interview/`：保留演练/辅助/资料整理的 Agent、prompt、Application 与 target 适配；不再拥有通用媒体管线。
- `apps/agent/src/conversation/`：只提供 `VoiceTarget` 适配所需的发送、取消、等待端口；不 import `voice` 的实现。
- `apps/desktop`：采集、播放、参考信号、回声评分与 IPC 校验；不做 VAD/ASR/打断策略。
- `packages/ui`：麦克风与播放适配、状态展示；不判断 provider、不决定打断策略、不解析工具输出。
- `packages/shared`：只放 renderer/main 的 `VoiceChannels` 与 DTO；不放 VAD/ASR/provider 内部类型。
- 依赖方向：`desktop/ui → shared`；`host → voice + interview + conversation`；`voice` 只依赖 `core` 与端口，不反向依赖领域。

## 曾考虑的替代方案

- **每个模式各写一套语音链路：** 接入最快，但 VAD/ASR/打断/朗读会有多份真相，修一个问题要改多处；舍弃。
- **把 VAD `speech-started` 直接接回 `cancelReply`：** 这正是 11-08 Note 明确否决的做法；它会把辅助模式误当语音对话，也没有回声门控。保留否决，但改为由 `VoicePolicy.bargeIn` 显式选择 `onset` 或 `settled`。
- **要求用户戴耳机，或朗读时半双工停止监听：** 把回声问题推给用户，外放场景不可用；舍弃。改为参考信号 + 双讲检测 + ASR 后兜底。
- **等整段回复生成完再朗读：** 首字延迟随回复长度线性增长，与现有逐帧 TTS 和 11-29 Note 的结论冲突；舍弃。
- **让 renderer 决定是否打断/是否忽略：** renderer 更接近设备，但会把产品策略分裂到宿主；只允许它上报 `echoScore` 与设备事实，策略留在 agent。
- **只停播放，不取消模型：** 用户听到声音停了，但模型还在生成、Turn 还在占位，下一轮会被活动 Turn 阻塞；舍弃。
- **自研完整 AEC/NLMS 自适应滤波器：** 效果上限最高，但超出当前阶段，且 OS/WebRTC AEC 已有一层；先用“AEC + 已知参考的双讲检测 + ASR 兜底”，实测不够再升级。

## 验收标准

- 可观察结果：
  - 演练/对话模式外放、不戴耳机时，AI 朗读中用户开口，300–400ms 内停止朗读并取消当前模型回复。
  - 用户开头 300ms 的语音不丢，能正常进入 ASR 并 settle。
  - 连续 10 分钟 AI 朗读不出现自打断、自回复或重复用户消息。
  - 辅助模式仍保持“turn 确认后才取消并回复”，不被 VAD onset 误打断。
- 自动化验证：
  - fake ports 覆盖：generating 时 onset → abort TTS + cancel reply + 输入继续；`echoScore` 高 → 不打断且 utterance 被丢弃；`assist` settled → settle 后才取消；取消后的迟到 `text-delta` 不产生 TTS。
  - worker host 覆盖：演练 `text-delta` → 递增 `tts-speak`；打断 → `aborted` 帧；停止路径不泄漏 utterance。
  - UI 覆盖：`useTtsPlayback` 清队列与短淡出；`useVoiceConversation` 上报 `echoScore`、`echoCancellation` 与播放状态。
- 需要的实机验证：
  - Windows 11 + 普通扬声器，分别在 50cm/1m、正常音量/较大音量下测试。
  - 对比 `echoCancellation` 开启/关闭、系统 AEC 可用/不可用。
  - 记录自打断次数、自回复次数、打断延迟、首字保留率。

## 风险

- 双讲检测是启发式：混响、外放音量、设备延迟都会影响阈值；必须用真实设备校准，不能只用合成信号宣称通过。
- `createMediaElementSource` 会改变播放路径，可能影响现有音量、淡出和自动播放行为；需要回归测试。
- `echoScore` 延迟与 VAD 延迟叠加，极端情况下打断会到 400ms 以上；如果实测不可接受，再调 `VAD_MIN_SPEECH_MS` 或加“短按打断”兜底。
- OS AEC 在不同 Windows 设备上表现差异大；已知参考的双讲检测是必要补充，但不能保证 100% 消除。
- 多 Step Turn 可能产生多条 assistant 消息和工具前后文本；第一阶段只朗读用户可见的 assistant 文本增量，工具中间文本是否朗读需要实测后再定。
- 取消模型依赖 provider 响应 abort；若上游不响应，Turn 可能延迟落账。用 `bargeEpoch` 丢弃迟到结果，但不静默跳过落账。
- 第一阶段不支持 team/handoff 和多 Bot 语音；不要用会话 ID 前缀或默认回落伪装支持。
