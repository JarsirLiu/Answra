# Note：演练自动朗读改为逐帧增量，消除整段回复等待静音

状态：已实施

## 问题

面试演练的自动朗读要等 assistant 文字**全部生成完**才开始合成。实测长点评时用户会先看到整段文字、再听到声音，中间是数秒静音；用户指出「等 AI 文本回复结束才 TTS 肯定不可行」。

## 涉及范围

- `apps/agent/src/interview/tts/rehearsalSpeech.ts`：从「整段投影」改为「增量投影 + 收口关流」。
- `apps/agent/src/host.ts`：订阅 `sessionFrames.onLiveFrame`，只把演练会话的 `text-delta` 转成 `tts-speak` 增量；收口与中止都发 `final` 关流。
- `apps/agent/test/interview/tts/rehearsalSpeech.test.ts`、`apps/agent/test/worker/host.test.ts`：增量形状、按角色过滤、收口/中止关流。
- `docs/notes/proposed/feature/2026-11-27-interview-rehearsal-tts.md`：更新实施进度，仍保持 `proposed`（真机 Key 验收未完成）。
- 不改 `TtsSpeakIntent` 协议、`@answra/tts`、`apps/desktop`、`packages/ui`。这些层早已支持多帧增量：桌面按 `messageId` 归并、`final` 关流，renderer 按 `messageId:sequence` 去重并串行播放。

## 根因

链路停在 TTS Note 里标注的「首版退化」上：

- `apps/agent/src/core/session/itemRecorder.ts` 只在 Turn 收口、`finish.outcome === "completed"` 时触发 `onAssistantMessageFinished`；
- `apps/agent/src/host.ts` 在这个回调里用 `rehearsalSpeechIntent` 把**整条已收口消息**压成一条 `{ delta: 全文, final: true }`；
- 桌面 `TtsService` 收到这一帧才 `startAuto` 开 `sentence-pipeline` 合成。

首字延迟因此等于「模型生成完整回复（[原 Note](../../proposed/feature/2026-11-27-interview-rehearsal-tts.md) 估 300 字约 6–8s）+ 读 keychain + 首句合成往返」，与该 Note 第 42 行「分段流水线把首字压到第一句 + 一次合成」、验收标准「300 字首字 < 2s」直接冲突。

## 决定

### 1. 用已有的 live 通道，不新增协议

`text-delta` 已经是 live-only 事件，`host.ts` 已把 `live-frame` 转发到桌面。宿主订阅 `onLiveFrame`，过滤 `interviewRoles.get(sessionId) === "rehearsal"` 且 `event.type === "text-delta"` 的帧，逐帧发：

```ts
{ conversationId: frame.sessionId, messageId: frame.messageId, sequence, delta, final: false }
```

`sequence` 按 `conversationId + messageId` 在宿主内递增，仅用于 trace 与桌面「同一消息只在首帧提示一次失败」。`LiveFrame.messageId` 来自 `StepStart.messageId`，与 `beginSessionTurn` 写入 `activeMessageId` 的值同源，所以收口回调的 `message.id` 能精确命中同一条流。

### 2. `final` 只关流，不追加文本

收口时发 `{ delta: "", final: true }`。桌面 `createTtsTextChannel.push("")` 会忽略空 delta，`finish()` 关闭流让 chunker 用 `flush()` 吐出尾部。这样即便 live 帧丢失，也只会少读几个字，**不会重复朗读整段**——这是放弃「收口再发一次全文」的关键理由。

### 3. 中止也要关流

`onAssistantMessageFinished` 只在 `completed` 时触发；`aborted`/`failed` 时若不留 `final`，桌面的 utterance 会一直挂在 `auto` map 里。因此 `onTurnFinished` 对序号表中该会话尚未关闭的消息逐条补发 `final`，再丢弃该会话的序号表；`onAssistantReply` 正常关流时先移除对应条目，避免重复。

### 4. 不照搬 airi 的 MarkdownSegmenter

对比 `D:\apps\airi`（见「曾考虑的替代方案」），其主链路同样是逐 token `write()`、硬标点无条件成块、`boost=2 / min=4 / max=12`，与 Answra 的 `chunk/stream.ts` 默认值一致。airi 额外的 `MarkdownSegmenter` 解决的是「未闭合代码块/公式/链接被读出」的正确性问题，不是首字延迟前置。先用真实 Key 验证是否真会读错，再决定是否补这一层。

## 修复

- `rehearsalSpeech.ts` 导出 `rehearsalSpeechDelta` / `rehearsalSpeechFinal`，删除整段投影与 `speakableText`。
- `host.ts` 新增独立的 `onLiveFrame` 订阅：只处理 `rehearsal` 角色 + `text-delta`，按 `conversationId + messageId` 分配递增 `sequence`。
- `onAssistantReply` 正常收口时移除序号条目并发 `final`；`onTurnFinished` 对中止/失败遗留的消息补发 `final` 后丢弃整组序号，避免桌面 `auto` map 泄漏。
- `final` 的 `delta` 为空，桌面 `channel.push("")` 忽略空串、`finish()` 让 chunker 用 `flush()` 吐出尾部；丢 live 帧只会少读几个字，不会重读整段。

## 曾考虑的替代方案

- **在 `SessionItemRecorder` 加通用增量 hook**：可行但会把领域 TTS 需求塞进跨领域漏斗，影响 conversation/coding 全部消费者，违背「core 不承载领域策略」。舍弃。
- **在 renderer 的 text-delta 上触发朗读**：原 TTS Note 已否决（`useConversationView` 会重放历史帧，读到半截或重复）。舍弃。
- **照 airi 加 MarkdownSegmenter（方案 B）**：正确性更强，但要多等一个安全句末，首字反而可能变慢，且需新增 tts 包内模块与测试。留作实测后的迭代，不在本次。
- **并发 2→4、补 `tts.ttfb_ms` 埋点、流式 provider 模式（方案 C）**：airi 的 TTFB 指标自己也还没接生产。没有真实 Key 的量测前调参数是盲调，舍弃。
- **收口再补发一次全文**：会与逐帧增量重复朗读，且丢帧时会把已读内容重读一遍。舍弃。

## 后果与防回退

- 演练朗读的语义从「Turn 收口后朗读全文」变成「正文产出即朗读」；首字只取决于第一句生成 + 一次合成，不再随整段长度线性增长。
- live 通道允许丢帧：丢帧只少读几个字，不能为「补可靠」改走 durable 通道，否则又退回等收口。
- `onLiveFrame` 必须按 `interviewRoles` 过滤；辅助与资料整理永远不发朗读意图，真实面试官说话时不得插话。
- `final` 必须由宿主在收口**和中止**两条路径都发出；删掉中止兜底会让桌面 `auto` map 泄漏未关闭的 utterance。
- 新增任何面试子模式时，若希望朗读，必须显式登记 role；不靠会话 ID 前缀推断。

## 验证

- 单测：`rehearsalSpeechDelta` / `rehearsalSpeechFinal` 的形状与收口空 delta；host 收到演练 `text-delta` 发递增 `sequence` 的增量帧，assist 会话不发，`completed` 与 `aborted` 都发 `final`。
- 门禁：`pnpm verify` 全绿、`pnpm notes:check` 通过。
- 待实测（自动化覆盖不到）：真实 TTS Key 下的中文音色、300 字回复首字延迟是否 < 2s、段间静音是否可接受、Markdown 符号是否被读出、打断体验。未完成前原 TTS Note 保持 `proposed`。
