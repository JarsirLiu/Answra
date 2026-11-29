# Note：被打断的演练回复仍被朗读

状态：已实施

## 问题

面试演练里用户开口打断（或主动停止回复）之后，面试官上一轮已经中止的回复还会被 TTS 读出来：用户听到的是「前一句被错过一半、后面接着念」的旧回复，而不是刚刚生成的最新回复。文字 transcript 已经显示该轮是 interrupted，语音却继续把它当正常收尾朗读。

## 涉及范围

- `packages/shared/src/tts/contracts.ts`：`TtsSpeakIntent` 增加 `aborted` 收口语义
- `apps/agent/src/interview/tts/rehearsalSpeech.ts`：Turn 收口按 outcome 二选一
- `apps/agent/src/host.ts`：演练朗读收口改走 `rehearsalSpeechClose`
- `apps/agent/src/worker/protocol.ts`：`tts-speak` 帧复用 `TtsSpeakIntent`，不再重复声明字段
- `apps/desktop/src/main/agent/agentWorkerHost.ts`：透传 `aborted`
- `apps/desktop/src/main/tts/ttsService.ts`：中止收口只停合成，不 flush 缓冲
- 协议表面：worker → desktop 的 `tts-speak` 帧新增可选 `aborted`
- 相关 Note：[面试语音确认后打断辅助回答](../bug-fix/2026-11-08-interview-voice-does-not-interrupt-reply.md)、[演练朗读改为逐帧增量](../bug-fix/2026-11-29-rehearsal-tts-streaming-delta.md)

## 根因

演练的朗读是逐帧增量（`rehearsalSpeechDelta`），桌面 `TtsService` 用 `channel.push` 喂 `@answra/tts` 的流式切句器（`packages/tts/src/chunk/stream.ts`），切句器只把**成句**的片段交给合成器，剩下的半句留在缓冲里等 `flush()`。

Turn 中止时，`host.ts` 的 `onTurnFinished` 与正常完成走同一条路：发一个 `final: true, delta: ""` 的收口帧。桌面收到 `intent.final` 就调用 `utterance.channel.finish()`，切句器随即 `flush()`，把被打断那半句的尾巴合成出来并播放。也就是说「打断」只中止了模型 Turn，没有中止朗读意图的收尾语义。

参照 airi（`D:\apps\airi`）：每条回复绑定自己的 turn/response 与独立 playback group，`response.interrupt(cause)` 会先 seal 文本、再 `playback.stop({ fadeMs })` 只静音这一个 group，被中断的回复不会补读尾部；新回复在另一个 group 里重新开始。

## 修复

- 收口意图分两种：`rehearsalSpeechFinal`（正常收口，允许 flush 尾巴）与新增的 `rehearsalSpeechAbort`（`final: true, aborted: true`，只关流）。
- `rehearsalSpeechClose(conversationId, messageId, sequence, outcome)` 是唯一判定点：只有 `outcome === "completed"` 才 flush，`aborted`/`failed` 一律丢弃。
- `host.ts` 的 `onTurnFinished` 改用 `rehearsalSpeechClose`；正常完成的短语仍由 `onAssistantReply` 收口，逻辑不变。
- 桌面 `TtsService.processIntent` 遇到 `aborted` 走 `abortUtterance`：中断合成、关流、从 `auto` 表移除该消息，并向渲染层广播 `stopped`，清掉这条回复已合成的排队音频；不创建新的 utterance，也不 flush 缓冲。
- 渲染层无需改动：`useTtsPlayback` 收到 `stopped` 已经会清队列并暂停当前音频。

## 决定

- 「Turn 是否正常完成」是朗读能否读尾巴的唯一依据，由 agent 在 `onTurnFinished` 判定并下传，桌面不自行推断 Turn 语义。
- 中止收口不新增事件类型，复用现有 `tts-speak` 帧 + 一个可选布尔字段，避免多一条平行通道。
- 打断仍然只发生在 ASR 结算之后（沿用 [2026-11-08 Note](../bug-fix/2026-11-08-interview-voice-does-not-interrupt-reply.md) 的产品决定），本次不把 VAD 开口接回取消路径。

## 曾考虑的替代方案

- **中止时干脆不发收口帧：** 舍弃。桌面 `auto` 表里的 utterance 永远不会关闭，`controller` 泄漏，后续同一会话的 `stop` 也会一直持有失效条目；协议需要显式收口。
- **中止时发 `final` 并在桌面用 `stop({ conversationId })` 兜底：** 舍弃。`stop` 会连新回复的意图一起按代际丢弃，且无法区分「这条消息中止」与「整个会话静音」，容易把刚生成的最新回复也吞掉。
- **在 agent 侧不发该消息的剩余增量、让切句器自然超时：** 舍弃。切句器没有超时收口语义，缓冲会一直挂到下一次 flush，仍然会被读出来。
- **按 airi 的做法在 VAD 开口瞬间打断朗读与回复：** 舍弃。产品上已明确语音开口不算打断信号，实际打断点是 ASR 确认的 turn；本次只修正收口语义。
- **桌面记录「已打断的 messageId」并丢弃后续增量：** 舍弃。协议里同一条消息的增量顺序稳定，收口帧到达后不再有增量；额外黑名单只是防御性状态。

## 后果与防回退

- 被打断或失败的回复不再发出语音，用户只会听到最新一轮回复；文字 transcript 仍保留被打断的半句。
- `TtsSpeakIntent.aborted` 只允许出现在 `final` 帧；新增收口路径必须走 `rehearsalSpeechClose`，不要在 `host.ts` 里手写 `final` 意图。
- 桌面新增朗读消费者时同样要处理 `aborted`：它的语义是「停合成 + 清排队音频」，不是「正常结束」。

## 验证

- `apps/agent/test/interview/tts/rehearsalSpeech.test.ts`：`aborted` 收口形状，以及 `rehearsalSpeechClose` 仅对 `completed` flush。
- `apps/agent/test/worker/host.test.ts`：「stops reading a rehearsal reply that was interrupted before it finished」用慢速 SSE 端点造出「回复读到一半被打断」，断言收口帧为 `{ final: true, aborted: true, delta: "" }`。
- `apps/desktop/test/tts/ttsService.test.ts`：正常收口 flush 尾巴并合成；`aborted` 收口不请求合成、不产出音频，并广播 `stopped`。
- 定向运行 `pnpm --filter @answra/agent exec vitest run test/interview test/worker`、`pnpm --filter @answra/desktop exec vitest run test/tts`，以及两个包的 typecheck 与 biome。

## 风险

- 中止时清空的是整个会话的渲染层队列；如果未来同一会话允许并发多条朗读流，需要把 `stopped` 收敛到消息级，而不是会话级。
- 收口帧到达前已经合成并发给渲染层的音频只会在 `stopped` 广播后停止，存在百毫秒级延迟；真要做到「开口即静音」需要在 VAD 层新增打断策略，属于独立产品决定。
