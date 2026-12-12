# Note：长段语音因空转录被整段丢弃

状态：已实施

## 问题

2026-12-12 演练中，用户连续说了一段约一分钟的自我介绍，界面没有任何用户消息；随后只问了一句「怎么我刚才说了那么一段的话都没听见吗？」，模型却正常收到了这一句。终端同时出现两次 `[interview-transcription] segment failed { code: "provider-error", retryable: false }`。

现象不是麦克风没工作，也不是 VAD 没触发：短句能正常识别，长句整段消失。用户看到的是「说了一长段话直接丢了」。

## 涉及范围

- 代码/模块：
  - `packages/asr/src/protocols/deepseekAsr.ts`、`openaiTranscriptions.ts`、`mimoChatAudio.ts`：空转录的语义。
  - `apps/agent/src/interview/turns/assembler.ts` 的输入语义（不改代码，补测试锁行为）。
  - `apps/agent/src/interview/runtime.ts`：不完整轮次的终端日志。
  - `apps/agent/src/interview/transcription/providerSource.ts`：失败段的诊断日志。
  - `packages/asr/src/errors.ts`：HTTP 状态码只用于诊断。
- UI/进程/协议/持久化表面：不新增 UI 提示；`TranscriptEvent` 形状不变；`config.json`、keychain 与 worker 线协议不变。
- 相关 Note：[面试模式麦克风对话输入](../../proposed/feature/2026-10-22-interview-microphone-conversation-input.md)、[云端 ASR 多协议 provider 架构](../../proposed/architecture/2026-11-11-cloud-asr-provider.md)、[接入 DeepSeek 语音识别](../feature/2026-12-11-deepseek-asr-provider.md)、[语音识别失败在终端留下可诊断日志](2026-12-11-interview-transcription-failure-logging.md)。

## 根因

当前链路是「VAD 断句 → 长语音按 4.5s 强切 → 每段单独请求 ASR → 同一 utterance 的所有 chunk 到齐后提交」：

1. `VadSegmenter` 在连续讲话达到 `VAD_MAX_CHUNK_MS = 4_500` 时，在 10ms 最低 RMS 窗处强切；一个约一分钟的自我介绍会变成十几个 chunk。
2. 每个 chunk 都独立发给云端 ASR，块与块之间没有上下文。
3. 强切点落在低能量处，切点之后如果用户刚好收尾，末尾可能留下一个「只有静音、没有语音」的短 chunk。
4. DeepSeek `/tools/asr` 对纯静音返回 `HTTP 200 + { text: "" }`；这是「这一段没有语音」的正常回答。
5. 但三个云端 adapter 都把空字符串当成 `provider-error`。空 chunk 于是变成一个 error 事件。
6. `InterviewTurnAssembler` 收到任何一个 error，就把整个 utterance 标成 `incomplete`；`InterviewRuntime` 只发出 `turn-incomplete` 事件，不把它交给 settler / Application，也不落用户消息。结果就是：十几块里有一块是静音，整段一分钟的话全部消失。

短句通常只有一个 chunk，不会遇到「某一块为空」的组合，所以表现为「短句能识别、长段不稳定」。

## 决定

云端 ASR 的空转录按「这一段没有语音」处理，作为空 chunk-final 进入 assembler；不完整轮次保持不进入对话，但必须留下可定位的终端日志。HTTP 状态码只用于诊断，不进入 transcript 事件或 UI。

## 修复

### 1. 空转录是正常结果，不是 provider 错误

三个云端协议只在 `text` 字段缺失或类型不对时报 `provider-error`；字段存在但内容为空时返回 `{ text: "" }`。这与本地 `LocalParaformerAdapter` 已有的语义一致：空文本作为空 chunk-final 进入 assembler，不污染同一 utterance 的其他 chunk。

- DeepSeek：`text: ""` → `{ text: "" }`。
- OpenAI 兼容：`text: ""` → `{ text: "" }`。
- MiMo：命中 `content` / `text` 字段但内容为空 → `{ text: "" }`；完全匹配不到任何响应形状仍然 fail-closed。

### 2. 不完整轮次不再静默消失

`InterviewRuntime` 在发出 `turn-incomplete` 前写一条不含音频与文本的终端日志：

```ts
console.warn("[interview-transcription] turn incomplete", {
  sessionId: turn.sessionId,
  turnId: turn.turnId,
  missingChunkIndexes: turn.missingChunkIndexes,
  recognizedChunks: turn.chunks.length,
});
```

日志只回答「哪一轮、缺哪些块、已经识别出几块」，不打印用户内容。这样即使将来出现真实 provider 故障，也能在终端区分「没说话」和「识别失败」。

### 3. HTTP 状态码只用于诊断

`AsrProviderError` 增加可选 `status` 字段，`httpStatusError` 写入状态码；`CloudSegmentTranscriptionAdapter` 在失败时记录 `chunkIndex`、`boundary`、`durationMs`、稳定错误码与 `status`。响应正文、音频与 Key 仍不进入日志。

## 曾考虑的替代方案

- **把空 chunk 直接忽略，不产出事件：** 舍弃。assembler 会把它当成缺片，反而让整个 utterance 变成 incomplete；空 chunk 必须作为「已处理但没有文本」的块存在。
- **不完整轮次只要有文本就提交：** 本次不做。它会掩盖真实缺块，让模型在缺少半句的情况下回答；先修掉「把正常静音误判为错误」这个根因，保留 incomplete 的显式语义。真实网络故障仍由重试/后续产品策略处理。
- **把 4.5s 强切直接放大到 30–60s：** 当时不做。`VadSegmenter` 每帧追加都会复制整个 chunk；长块需要单独的评测与缓冲改造。2026-12-12 用真实样本完成评测并改成「云端 30s 安全阀 + 容量倍增」后已实施，见[云端 ASR 按 4.5 秒强切把长回答切碎](2026-12-12-interview-cloud-chunk-limit.md)。
- **在 UI 显示「有一段没识别」：** 本次不做。上一轮已明确转录失败只留终端日志；本次先保证正常静音不再触发失败，避免用提示掩盖根因。

## 后果与防回退

- 一个 utterance 内出现静音块时，其他块仍会按 `chunkIndex` 合并提交；只有所有块都为空时文本为空，`if (text)` 继续阻止空消息进入对话。
- `turn-incomplete` 仍然不会变成用户消息；它现在至少会在终端留下可定位的日志。
- 协议测试锁定「空串是成功、缺字段是失败」，assembler 测试锁定「最后一块为空仍提交前面的文本」。
- 日志字段只允许稳定码、块索引、时长与 HTTP 状态；禁止加入音频、响应正文或 Key。

## 验证

- 端点行为实测（DeepSeek `/v1/tools/asr`，合成音频）：4s 纯静音返回 `HTTP 200 + { text: "" }`；60s 中文语音一次请求可返回完整文本。证明空串是正常静音结果，且长段本身不需要被切得那么碎。
- `pnpm --filter @answra/asr test`：22 个用例通过（DeepSeek/OpenAI/MiMo 空转录与缺字段分支）。
- `pnpm --filter @answra/asr typecheck`、`pnpm --filter @answra/agent typecheck` 通过。
- `apps/agent/test/interview/turns/assembler.test.ts`：4 个用例通过，包含「空尾块仍提交前半句」。
- `pnpm --filter @answra/agent exec vitest run test/interview test/worker/host.test.ts`：143 个用例通过。
- 需要的实机验证：在不戴耳机、普通外放的 Windows 11 上连续说一段 30–60 秒自我介绍，确认：
  - 终端不再因静音尾块出现 `provider-error`；
  - 用户消息完整出现，模型能接住这段内容；
  - 若仍有 `provider-error`，新日志会给出 `chunkIndex`、`durationMs` 与 `status`，可直接区分是 4xx/5xx 还是网络问题。
