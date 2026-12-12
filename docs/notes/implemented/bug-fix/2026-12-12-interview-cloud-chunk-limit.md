# Note：云端 ASR 按 4.5 秒强切把长回答切碎

状态：已实施

## 问题

用户反馈「说的话长一点就识别不准 / 听不见」，并明确担心 4.5s 强切会让 ASR 不准。此前只把 4.5s 当成一个调参值，没有用真实样本验证它对识别质量的影响。

2026-12-12 用同一段 64 秒中文自我介绍（16kHz 单声道）直接请求 DeepSeek `/v1/tools/asr`，对比整段与分段的结果：

| 送法 | 结果 |
| --- | --- |
| 整段 64s 一次请求 | 全文正确，无错字 |
| 4.5s × 15 段 | 「消费者**线程池**配置」→「消费者**现城池**配置」；「监控和**告警**」→「监控和**告景**」；「我**学会了**」被切成「我**学。为了**」 |
| 15s × 5 段 | 基本正确，但切点处出现「测试以**及及运。为**团队」这类断词 |
| 20s × 4 段 | 仍出现「**定位。题**」「现成池」等切点错误 |

结论不是某一家的模型不行，而是「把一句话切成互不相关的短段」本身在破坏上下文。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/interview/vad/config.ts`：新增 `VAD_MAX_CLOUD_CHUNK_MS = 30_000`，本地 `VAD_MAX_CHUNK_MS = 4_500` 保留。
  - `apps/agent/src/interview/vad/segmenter.ts`：强切上限改为构造参数；PCM 改为按需倍增容量。
  - `apps/agent/src/interview/vad/pipeline.ts`：`start(sessionId, { maxChunkMs })` 按会话传入上限。
  - `apps/agent/src/interview/runtime.ts`：按转录目标选择上限。
- UI/进程/协议/持久化表面：无变化；分段仍产出 `AudioSegment`，worker 线协议与 transcript 事件不变。
- 相关 Note：[长段语音因空转录被整段丢弃](2026-12-12-interview-long-utterance-dropped-on-empty-asr.md)、[强切尾块被当成识别失败](2026-12-12-interview-split-tail-drops-long-utterance.md)。

## 根因

`VAD_MAX_CHUNK_MS = 4_500` 原本是本地批式识别器的约束：sherpa 离线解码是同步 native 调用，块越长阻塞主线程越久，所以必须切短。这个值被无条件复用到了云端路径：

1. 云端 adapter 一次请求就能处理一分钟语音，4.5s 是人为限制，不是端点约束。
2. 每段独立请求，段与段之间没有上下文；切点又是 10ms 最低 RMS 窗，不等于自然停顿，可能落在词中间。
3. 段越多，切点越多，错字与断词概率越高；一分钟回答会产生十几个切点。

## 决定

分段上限跟随转录目标，而不是全局一个常数：

- 本地批式识别：保持 `4_500ms`，不改变同步解码的阻塞预算。
- 云端批式识别：`30_000ms` 安全阀。它只用于限制内存与单次请求体积，不是目标分段长度；绝大多数面试回答会整段提交，不再被切碎。
- `InterviewRuntime.start` 按 `transcription === undefined`（本地）还是云端配置选择上限，经 `InterviewVadPipeline.start` 传给每个 source 的 `VadSegmenter`。

同时把 `VadSegmenter` 的 PCM 追加从「每帧整块复制」改为按需倍增容量：30s chunk 约 960KB，旧实现每 100ms 复制一次，一次长回答会产生上百 MB 临时分配。

## 修复

- `VadSegmenterOptions.maxChunkMs`；缺省仍是 4.5s，既有调用与测试不受影响。
- `OpenChunk` 增加 `pcmLength`，`pcm` 作为容量缓冲；`appendChunk` 在容量不足时倍增，`closeChunk`/`splitLongChunk` 只读取有效前缀。
- `InterviewVadPipeline.start(sessionId, { maxChunkMs })` 把上限固化到会话，source 延迟创建时读取同一值。
- `InterviewRuntime.start` 按云/本地选择 `VAD_MAX_CLOUD_CHUNK_MS` / `VAD_MAX_CHUNK_MS`。

## 曾考虑的替代方案

- **保持 4.5s，只靠重叠去重：** 舍弃。实测错字来自上下文缺失，不是重叠不足；增大重叠只会重复识别同一段话。
- **统一提高到 15–20s：** 舍弃为最终值。实测 15s/20s 仍有切点断词；既然云端能处理 30s，没必要为省一点延迟继续切。
- **云端完全不设上限：** 舍弃。极端长回答（数分钟）会持续占用内存并逼近 10MB WAV 上限，失败面更大；30s 是安全阀。
- **改成流式 ASR（边说边出字）：** 当前不做。需要新的流式协议与部分结果合并语义，属独立能力；先用批式把准确率修到可用。
- **降低 VAD 收口静音（1.2s）来减少等待：** 不做。会在正常换气处误切，问题更大。

## 后果与防回退

- 云端长回答的最终文本只在用户停顿 1.2s 后才开始识别；相比 4.5s 分段，模型开始回答约晚 1–2 秒。这是为准确率接受的代价。
- 30s 仍会在超长回答中切一次；切点选最低 RMS 窗，且尾块按空块收口，不会再导致整轮作废。
- 本地路径行为完全不变（4.5s），`VAD_MAX_CHUNK_MS` 不得被云端逻辑复用。
- 新增测试锁定「30s 上限下 10s 回答不切分」；不要把该测试改回默认 4.5s 来迁就实现。
- 真实准确率证据来自 2026-12-12 的 DeepSeek 实测；换端点或换模型时应重跑同一段样本，不能凭参数推断。

## 验证

- 端到端实测（DeepSeek `/v1/tools/asr`，64s 中文样本）：整段无错字；4.5s × 15 段出现「现城池」「告景」「学。为了」；15s/20s 仍有断词。
- `apps/agent/test/interview/vad/segmenter.test.ts`：`maxChunkMs: 30_000` 下 10s 连续语音不产出分段；默认 4.5s 的强切、回退切点、重叠用例保持通过。
- `pnpm --filter @answra/agent exec vitest run test/interview test/worker/host.test.ts`：146 个用例通过。
- 需要的实机验证：不戴耳机连续说 60 秒自我介绍，确认用户消息完整、错字明显减少；终端不再出现 `audio-too-short` 导致的整轮丢弃。
