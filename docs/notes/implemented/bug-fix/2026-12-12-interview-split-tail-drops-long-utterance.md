# Note：强切尾块被当成识别失败，长语音仍然整段丢弃

状态：已实施

## 问题

空转录语义修复后（[长段语音因空转录被整段丢弃](2026-12-12-interview-long-utterance-dropped-on-empty-asr.md)），用户仍然反馈「说话短一点能识别，说得长一点又听不见」。终端日志给出了新的、不同的失败形态：

```text
[interview-transcription] segment failed {
  sessionId: '21f12e2d-…',
  code: 'audio-too-short',
  retryable: false
}
[interview-transcription] turn incomplete {
  sessionId: '21f12e2d-…',
  turnId: '21f12e2d-…:candidate-1',
  missingChunkIndexes: [ 14 ],
  recognizedChunks: 14
}
```

14 个 chunk 已经识别成功，只因为第 15 个（`chunkIndex = 14`）不足 300ms，整轮被判定 `incomplete`，全部文本没有进入对话。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/interview/vad/segmenter.ts`：强切位置与尾块产出。
  - `apps/agent/src/interview/transcription/segmentRules.ts`：新增「不可转录尾块」纯规则。
  - `apps/agent/src/interview/transcription/providerSource.ts`、`transcription/local/adapter.ts`：尾块按空块收尾。
  - `apps/agent/src/interview/turns/assembler.ts`：语义不变，仍要求每个 `chunkIndex` 都有终态。
- UI/进程/协议/持久化表面：无变化；`TranscriptEvent` 形状、`turn-incomplete`、worker 线协议都不变。
- 相关 Note：[长段语音因空转录被整段丢弃](2026-12-12-interview-long-utterance-dropped-on-empty-asr.md)、[云端 ASR 按 4.5 秒强切把长回答切碎](2026-12-12-interview-cloud-chunk-limit.md)。

## 根因

强切与收口发生在两个不同的时间点，尾块因此可能几乎没有音频：

1. `VadSegmenter.splitLongChunk` 在 chunk 达到上限时切分，切点优先选最低 RMS 的 10ms 窗；句尾静音的 RMS 最低，切点经常落在句尾。
2. 切点被钳制在 `chunkSamples - MIN_TRANSCRIBABLE_SEGMENT_MS`（块尾前 300ms），后继 chunk 从 `cut - 100ms` 开始。
3. 用户收口时，`speech-ended` 的 `atSample` 是**最后一个语音样本**，不是流末尾；它可能早于后继 chunk 的起点。
4. `closeChunk` 于是产出一个 0–300ms 的 continuation 尾块。
5. 本地与云端 adapter 都把 `< 300ms` 一律视为 `audio-too-short` 错误；`InterviewTurnAssembler` 收到 error 后把整个 utterance 标成 `incomplete`；`InterviewRuntime` 不交给 settler，用户看到整段话消失。

短句只有一个 chunk，不经过强切，所以永远正常；超过 4.5s 的回答才有概率踩到。

## 决定

强切尾块是分段器自己的产物，不是用户的识别失败：`chunkIndex > 0` 且时长 `< MIN_TRANSCRIBABLE_SEGMENT_MS` 的段，按空 `chunk-final` 收尾，让 assembler 正常提交前面已识别的文本。首块过短仍然返回 `audio-too-short`，因为它可能是真实的超短语音或异常输入。

## 修复

- 新增 `segmentRules.ts`：`segmentDurationMs` 与 `isUntranscribableTail`，本地与云端 adapter 共用同一判定。
- `CloudSegmentTranscriptionAdapter` 与 `LocalParaformerAdapter` 在长度检查前先处理尾块：直接返回空 `chunk-final`，不访问引擎/网络。
- 本地 adapter 原先「超短段必须显式报错」的注释与行为同步改正：超短**尾块**按空块处理，超短**首块**才报错。
- 分段器 `closeChunk` 把结束位置钳制到已写入字节数，避免复用容量缓冲后切出越界数据。

## 曾考虑的替代方案

- **让分段器不产出尾块：** 舍弃。前一个 chunk 已经发往转录，无法回填；直接丢弃尾段又会让 assembler 永远收不到 `utterance-end`，整轮同样不会提交。
- **所有 `< 300ms` 的段一律按空块：** 舍弃。首块过短可能是真实问题（异常音频、设备故障），全部吞掉会把故障变成「用户没说话」，与「转录失败只留终端日志、不静默降级」的原则冲突。
- **在 assembler 里容忍缺失 chunk：** 舍弃。会用半句话让模型回答，并掩盖真实的 provider 故障；缺块语义必须保留。
- **把强切点限制在最后 300ms 之前（禁止句尾切分）：** 单独做不够。尾块仍可能在 0–300ms 之间，且会让长语音的切点更偏离自然停顿；正确的收口位置在 adapter 的「可转录性」判定，而不是继续调切点。

## 后果与防回退

- 强切尾块里最多约 300ms 的尾音不再送去识别：本地引擎本来就解不了，云端对这类段只返回空串。代价是可能丢掉最后一个字的一小段尾音，远小于整段丢失。
- 首块仍然保留 `audio-too-short`；真实故障不会被尾块规则掩盖。
- 尾块规则只按 `chunkIndex` 与时长判断，不读取文本、不改变 `TranscriptEvent` 形状，UI 与协议零变化。
- `turn-incomplete` 日志仍然保留：出现任何其他缺块时，终端依旧能看到 `missingChunkIndexes`。

## 验证

- `apps/agent/test/interview/vad/segmenter.test.ts` 新增用例，复现真实时序：47 帧语音后在句尾静音达到 4.5s 强切，用户在第 69,000 样本收口，尾块约 200ms，`isUntranscribableTail` 为 true。
- `apps/agent/test/interview/transcription/local.test.ts`：`chunkIndex = 3` 的 280ms 段返回空 `chunk-final` 且不触发引擎；`chunkIndex = 0` 的 280ms 段仍返回 `audio-too-short`。
- `pnpm --filter @answra/agent exec vitest run test/interview test/worker/host.test.ts`：146 个用例通过。
- 需要的实机验证：重启 `pnpm dev` 后连续说 60 秒以上自我介绍，确认不再出现 `audio-too-short`，用户消息完整出现。
