# Note：跨回复朗读改为最新抢占与开口即停

状态：已实施

## 问题

用户连续问两个问题时，TTS 的播放顺序和真实意图不一致，出现过两种相反的坏结果：

1. **回头补读**：上一段回复的文字已经收口、下一段回复也已经生成，但 TTS 先读**最新**的回复，再回头补读上一条的剩余部分。
2. **让用户干等**：为了避免上面的乱序，曾改成「会话级串行」，于是上一条没读完时，新回复必须排在它后面。用户已经问了新问题，却要听完旧答案才能听到回答。

第一种是乱序，第二种是顺序正确但时机错误。两者都源于同一个错误：把「朗读顺序」和「用户已经插入新输入」这件事分开处理。

## 涉及范围

- `apps/desktop/src/main/tts/ttsService.ts`：自动朗读由「每会话串行」改为「新回复抢占旧回复」。
- `apps/agent/src/voice/projector.ts`：开口打断除关闭开放流外，还要发出会话级停止。
- `apps/agent/src/host.ts`、`apps/agent/src/worker/protocol.ts`：新增 `tts-stop` worker 帧。
- `apps/desktop/src/main/agent/agentWorkerHost.ts`、`agentService.ts`、`apps/desktop/src/main/index.ts`：转发 `tts-stop` 到 `TtsService.stop()`。
- `packages/shared/src/tts/contracts.ts`：修正音频帧注释——跨消息不排队，宿主停掉更早的回复。
- 测试：`apps/desktop/test/tts/ttsService.test.ts`、`apps/agent/test/voice/projector.test.ts`、`apps/agent/test/worker/host.test.ts`、`apps/agent/test/interview/agent.test.ts`。
- 相关 Note：[演练 TTS](../../proposed/feature/2026-11-27-interview-rehearsal-tts.md)、[开麦打断朗读竞态](2026-11-29-interview-tts-stop-open-mic-race.md)。

## 根因

三处各自成立、合起来就出错：

1. **main 侧每条消息独立合成**：`TtsService.startAuto()` 给每条 assistant 消息创建一条合成流并立即 `run()`；`auto` 只按 `messageId` 存，没有跨消息约束。哪条先合成完，哪条就先推给渲染层。
2. **renderer 只有一个到达顺序 FIFO**：`useTtsPlayback` 收到音频帧就入队、串行播放，不按 `messageId` 归组。于是「先合成完」直接变成「先播」。
3. **开口打断找不到已收口的消息**：`SpeechProjector.onAssistantReply()` 在文字收口时把该消息从开放流里删除；之后用户开口，`abort()` 遍历不到这条消息，不会发 `speechAbort`，main 也就不会停合成、renderer 不会清播放队列。

airi 的处理可以对照：顺序只保证在**一条回复内部**，`VoiceResponse.openSpeech()` 打开流时就按 `previous` 预订播放顺序（`packages/core-agent/src/voice/output/response.ts:536-540`），真正入队前再 `await Promise.race([previous, this.done])`（同文件 `299`）。跨回复不排队——用户一开口，`admitCapture()` 立刻 `owner.interrupt({ cause: 'speech-input' })` 并等静音确认（`packages/core-agent/src/voice/input/attempt.ts:151-163`），`interrupt()` 淡出整组、abort 所有 producer、cancel 所有流（`response.ts:576-591`）。另有 intent 级 `interrupt/replace`（`packages/pipelines-audio/src/speech-pipeline.ts:415-428`）和播放器的 `maxVoices=1` + `steal-oldest`（`playback-manager.ts:49-54,310-338`）兜底。

## 决定

1. **跨回复不排队，最新一条直接抢占**：同一会话出现新的 assistant 消息时，先停掉上一条的合成与已排队音频，再开始新的一条。新回复的存在本身就证明用户已经问了新问题，旧回复应当让位。
2. **开口即停是会话级停止**：新增 `tts-stop` worker 帧，由 desktop main 调 `TtsService.stop({ conversationId })`。用户开口但新回复还没生成时，旧回复也必须立刻闭嘴。
3. **顺序只保证在一条消息内部**：同一 `messageId` 的音频帧按 `sequence` 播放；不同消息之间不存在排队关系。
4. **renderer 不做重排**：继续按到达顺序播放。main 在发新回复首帧前已经广播 `stopped` 清空队列，到达顺序就是播放顺序。

## 修复

1. **删除每会话顺序链**：`TtsService` 移除 `speechChains`，`startAuto()` 直接 `run()`，不再挂在上一条任务之后。
2. **新增抢占**：`processIntent()` 在创建新消息的合成流之前调用 `preempt(conversationId)`——abort 同会话更早的 utterance、finish 文本通道、广播 `stopped` 清渲染层队列。抢占**不升代际**，否则同一条新回复仍在流式到达的后续帧会被误丢。
3. **会话级停止帧**：`AgentFrame` 新增 `{ version: 1; type: "tts-stop"; conversationId }`。`SpeechProjector.abort()` 先调用 `emitStop(conversationId)`，再标记开放流静音；`host.ts` 把停止帧发到 desktop main。
4. **desktop 转发到合成服务**：`AgentWorkerProcess.onTtsStop()` → `AgentService.onTtsStop()` → `main/index.ts` 调 `ttsService.stop({ conversationId })`。`stop()` 升代际、abort 该会话所有在飞合成、清空播放队列并广播 `stopped`。

## 曾考虑的替代方案

- **每会话串行，上一条读完再读下一条**：先采用后舍弃。顺序正确，但用户已经问了新问题时会被迫听完旧答案，最坏要等几十秒；airi 也不是这么做的。
- **renderer 按 `messageId` 归组，再按首帧到达顺序播放**：舍弃。首帧到达顺序本身就被「谁先合成完」污染，无法区分先后意图。
- **复用 `tts-speak` 的 `aborted` 帧来停上一条消息**：舍弃。文字已收口的消息在投影里已被删除，没有稳定 `messageId`；而且只能停一条消息，覆盖不了同会话已入播放队列的音频。
- **在 renderer 用 transcript 顺序重排音频**：舍弃。播放层要读会话消息顺序，跨层依赖且容易和 resume/重放冲突。

## 后果与防回退

- 自动朗读的跨消息语义是「最新一条优先」：新增自动朗读入口不能绕过 `preempt()` 直接 `run()`，否则又会几条回复叠在一起或互相插队。
- `preempt()` 只能 abort 同会话、且不是当前 `messageId` 的 utterance；同一消息的多帧必须复用同一条流，不能被自己抢占。
- `preempt()` 不升代际；`stop()` 升代际。两者混用会让「新回复还在流式到达的帧」被判为过期而截断。
- 抢占时先广播 `stopped` 再发新音频；顺序反了渲染层会把新帧也清掉。
- 开口打断必须同时做两件事：发会话级 `tts-stop`、标记投影流静音；只做其中一件会留下「人已经开口但旧回复还在读」或「迟到增量又开新流」。
- 手动朗读仍是独立链路：先停全部自动朗读，再以 `whole-text` 播放；不要把手动朗读接入抢占判定。

## 验证

- `apps/desktop/test/tts/ttsService.test.ts`：
  - 上一条第一句合成被挂起时，新回复仍立即发起合成；音频只有 `message-2`，并广播一次 `stopped`；上一条合成随后返回也不再补播。
  - 会话 stop 后，在飞合成被 abort，无音频、广播 `stopped`。
  - 既有 aborted / keychain 竞态 / 手动朗读用例保持通过（13 个用例）。
- `apps/agent/test/voice/projector.test.ts`：文字收口后 `abort()` 仍发送会话级停止；开放流同时被标记为 aborted。
- `apps/agent/test/worker/host.test.ts`：候选开口时同时产生 `tts-stop` 与消息级 `tts-speak(aborted)`。
- `apps/agent` 全量：160 文件 / 1295 用例通过；`apps/desktop` 全量：67 文件 / 540 用例通过。
- 真实设备上的双回复连读与开口打断尚未人工验收；代码与测试只证明抢占与停止语义。
