# Note：云端 ASR provider 接入与本地/云端显式切换

状态：提案

> 2026-11-29 修订（产品决定）：**AnswraSite 网关暂时没有 ASR 转发**，本轮先支持「用户自带模型」——配置形态与 TTS 一致：设置页让用户填自己的 ASR 端点与模型 `{baseUrl, model, apiKey}`，Key 进 OS keychain，音频从本机直连用户端点。因此决策 4 从「优先走自家网关 token」改为 BYO Key 路径；网关/登录态不是本方案的前置条件。本轮只更新本 Note，不改代码；实施时按下方「实施顺序」推进。

## 问题

当前面试转录只有本地内置 `paraformer-zh-small int8`：`LocalParaformerAdapter` 对 VAD 切出的 `AudioSegment` 整段同步解码，`recognizer` 由 desktop 组合根注入，`TranscriptionPump` 与 `InterviewRuntime` 都直接绑定这个具体类型。真实面试/会议音频的识别准确率不足，但“不准”可能来自 VAD 强切、pre-roll/hangover、loopback/麦克风质量、语言与口音，未必都是模型问题。

产品方向已把云端订阅列为终态主线（[面试语音识别管线与客户端 VAD 选型](2026-10-16-interview-asr-pipeline-and-vad.md)、[本地内置 ASR 路线](2026-10-21-local-asr-paraformer-small.md)），但当前代码没有可选的云端 provider，也没有 provider 选择、凭据、超时与错误路径。同时，[面试转录宿主接线](../../implemented/feature/2026-10-21-interview-transcription-host-wiring.md) 明确记录过“泵先消费具体 adapter，流式 provider 出现时再演进”；现在第二种 provider 即将出现，需要回访该决定，但不能把 VAD、turn assembler 或 reply 一起改掉。

2026-11-29 用户进一步裁定：网关不承担 ASR，先做 BYO 模型。这让凭据形态从「登录态短时 token」变成「用户自己的长期 API Key」，必须按 OS keychain + 显式 reveal 的既有纪律处理，且要在 UI 明确告知音频会离开本机、发往用户自填端点。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/interview/transcription/pump.ts`、`apps/agent/src/interview/runtime.ts`、`apps/agent/src/host.ts`、`apps/agent/src/worker/protocol.ts`：provider seam 与按会话配置注入。
  - `apps/agent/src/interview/transcription/cloud/`：新增 `CloudSegmentTranscriptionAdapter`（首个协议：`openai-compatible` 的 `/audio/transcriptions`）。
  - `packages/shared/src/asr/`、`packages/shared/src/channels/asr.ts`、`packages/shared/src/bridge.ts`：设置 DTO、频道与 bridge 面；不放供应商 wire 类型。
  - `packages/config/src/asr.ts`、`packages/config/src/contracts.ts`、`packages/config/src/store.ts`：非 secret 的本地/云端选择与 provider 字段（`config.json:asr`，可选字段，不升 `CLIENT_CONFIG_VERSION`）。
  - `packages/credentials/src/index.ts`：`asr-api-key:<providerId>` account 前缀，与 `tts-api-key:`、`local-model-api-key` 隔离。
  - `apps/desktop/src/main/asr/`、`apps/desktop/src/preload/index.ts`、`packages/ui/src/components/panels/`：设置存储、Key 读取与 reveal IPC、bridge 方法与设置分组（镜像 TTS，见 [TTS provider 架构](2026-11-28-tts-provider-architecture.md) 与 [TTS provider 设置](../../implemented/feature/2026-11-28-tts-provider-settings.md)）。
  - `examples/vad-asr-eval/`：评测 harness 需要允许替换 provider（当前写死本地 adapter）。
- UI/进程/协议/持久化表面：云端模式下音频离开本机，发往用户自填端点；desktop main 持有设置与 keychain，按会话经 worker 命令把 `{baseUrl, model, apiKey}` 注入 agent；Key 不进 renderer（除显式 reveal）、不进 argv/env、不写日志、不进 `config.json`。provider 选择是启动/会话级配置，不是 transcript 事件里的字段。
- 相关 Note：[面试语音识别管线与客户端 VAD 选型](2026-10-16-interview-asr-pipeline-and-vad.md)、[本地内置 ASR 路线与 Paraformer-zh-small int8 首选](2026-10-21-local-asr-paraformer-small.md)、[面试语音运行时模块边界与并行开发契约](../../implemented/architecture/2026-10-19-interview-runtime-module-boundaries.md)、[面试转录宿主接线](../../implemented/feature/2026-10-21-interview-transcription-host-wiring.md)、[桌面端云端模型调用契约](2026-10-18-desktop-cloud-model-call-contract.md)（仅借鉴 token 注入形态，本方案不接登录态）、[TTS provider 架构](2026-11-28-tts-provider-architecture.md)、[TTS provider 设置](../../implemented/feature/2026-11-28-tts-provider-settings.md)、[共享本地模型 API Key 的 keychain 边界](../../implemented/architecture/2026-11-13-shared-model-api-key-keychain.md)、[VAD + ASR 评测](../../implemented/process/2026-10-21-vad-asr-eval-harness.md)、[产品方向与 Agent 底座](2026-10-20-product-direction-and-agent-foundation.md)。

## 提案

### 决策 1：显式选择，不做静默 fallback

本地与云端是显式二选一，和 `ModelRouter` 对 Chat/Answer 的来源裁决保持同一种产品语义：选哪一路就只用哪一路。云端失败时上报明确的 `error` 事件（`unauthorized`、`timeout`、`provider-unavailable` 等），不自动改用本地模型，也不把本地失败偷偷上云。

理由：

- 同一段 interview 文本必须能回答“它是谁识别的”，否则准确率评测、计费、排障和用户信任都失去事实来源。
- 自动 fallback 会把网络故障、额度不足和模型质量混成一个“有时准有时不准”的黑盒，违反仓库对显式状态来源的要求。
- 10-21 Note 已明确本地路径是显式 provider 选型而非静默降级；本 Note 延续该边界。

配置形态用 `asr.mode: "local" | "cloud"`（默认 `local`，云端需显式选择并填好 provider）加 `asr.provider`（可空）。切换 provider 需要新会话，不能在同一 `sessionId` 内混用。

### 决策 2：先做 segment provider，首个协议是 OpenAI 兼容转录端点

第一阶段新增 `CloudSegmentTranscriptionAdapter`，实现 `TranscriptionProvider` 的 segment 分支：

- 输入沿用现有 `AudioSegment`（16 kHz、mono、`pcm_s16le`、`boundary` 与音频时间范围）。**不上传裸 PCM**：adapter 内封 RIFF/WAV 头（16-bit PCM、mono、16 kHz），按 `multipart/form-data` 提交。
- 首个协议固定为 `POST {baseUrl}/audio/transcriptions`：`file` 为 WAV，`model` 为用户填的模型 ID，`language` 可选，`response_format: "json"`；从 `text` 字段取转录。Qwen3-ASR-Flash、OpenAI `whisper-1`/`gpt-4o-*-transcribe` 等兼容端点都在这一层覆盖，不为单一厂商写分支。
- 输出只包含 `chunk-final` 与 `error`，不伪造 `partial`。UI 与产品文案不得把批式分段描述成实时流式。
- 保留 `sessionId`、`source`、`utteranceId`、`chunkIndex`、`startSample`、`endSample`、`revision`、`boundary`，不新增 provider 专属字段；错误事件用现有 `TranscriptionErrorCode`。
- 请求/响应字段名、模型 ID 与厂商目录只作为**配置数据**（后续可加 catalog 预设），不进 `packages/shared/src/schema/events.ts`，也不进 transcript。

streaming/WebSocket 留到实测延迟不达标后再评估。那时才需要让 pump 消费连续 PCM 帧、让 assembler 处理 `partial`；当前 `InterviewTurnAssembler.accept()` 会直接丢弃 `partial`，提前上流式只会多一套没有消费者的状态。

### 决策 3：把 pump/runtime 的 provider seam 打开

现有升级点集中在三处：

1. `transcription/pump.ts` 的 `SessionRuntime.provider: LocalParaformerAdapter` 与 `start(sessionId, provider: LocalParaformerAdapter)` 改为 segment provider 端口（`Extract<TranscriptionProvider, { inputMode: "segment" }>`），避免 pump 承担尚未实现的 stream 分支。
2. `InterviewRuntime` 的 `recognizer: RecognizerSource` 改为 `TranscriptionProviderSource`：本地 source 包装现有 `RecognizerSource` 与 `LocalParaformerAdapter`；云端 source 用本次会话注入的 `{baseUrl, model, apiKey}` 构造 `CloudSegmentTranscriptionAdapter`。装配结果按会话缓存，不混用两种 provider。
3. `host.ts`、`worker/protocol.ts` 的 `interview-start` 扩展一个可选的 `transcription` 配置字段；desktop `workerTransport.ts:94-106` 的 `createRecognizer()` 改为 `createTranscriptionProviderSource()`：从 `@answra/config` 读 `asr`，从 `@answra/credentials` 读 Key，按会话下发。VAD、turn assembler、settler、reply loop 的契约不变。

这是对 10-21 宿主接线 Note 中“泵消费具体 adapter”的定向修订：当时只有一种 provider，直绑具体类型是合理的；现在第二种 provider 出现，seam 必须打开。仍然不引入完整 `TranscriptionProvider` union 分支，也不引入插件/DI 框架。

### 决策 4：BYO Key 与配置（2026-11-29 修订）

用户已裁定网关不做 ASR，因此本方案**不新增云端能力位、不走登录 token、不调用 AnswraSite `/v1/*` 或 `/api/v1/*`**：

- 盘上只存非 secret：`packages/config` 新增 `asr` 段（`mode` + `provider: { id, label, baseUrl, model } | null`），`asr:prepare` 的本地模型路径仍由 desktop 资源清单持有，两路互不覆盖。provider id 用 `^[a-z0-9-]{1,32}$`（要拼进 keychain account）。
- API Key 由 desktop main 从 OS keychain 的 `asr-api-key:<providerId>` 读取（复用 `createSystemModelCredentialStore`，fail-closed，不回退明文或其它 account）；设置页默认掩码，reveal 是独立动作，不进 `getSettings` 返回值。Key 与 `tts-api-key:`、`local-model-api-key` 严格隔离并有测试锁定。
- Key 只在 desktop main 内存解密后，经 `interview-start`（或专用 `configure-transcription` 命令）按会话注入 agent；agent 只把它放进请求头。**禁止 argv、env、日志、renderer 读取**；不写 transcript、不写盘。
- 用户在设置里显式输入 `baseUrl` + `model` + Key。首次启用云端模式必须有明确告知：音频将发送到用户自填的第三方端点，不在 Answra 网关内。上传 source 范围按产品实际使用的音轨确定，不为“统一 provider”顺手上传未使用的音轨。
- 内网 `10.76.13.161:10017` 的 Qwen `/transcribe` 只能作为受控开发验证配置；无鉴权、无 TLS、地址不可控，**不得打包为默认端点**。
- 若未来网关上线 ASR 端点，那是另一个 provider/决策，需要单独 Note；本 Note 不预设它。

### 决策 5：错误、超时与并发

- adapter 把 HTTP/网络失败归一化为现有 `TranscriptionErrorCode`：`invalid-audio`、`audio-too-long`、`unauthorized`（401/403）、`timeout`（408/504 或本地超时）、`provider-unavailable`（429、503、连接失败）、`provider-error`（4xx/5xx 其它）、`cancelled`。错误信息不包含 Key、完整 response body 或用户端点以外的内部地址；避免把服务端原文直接透传到 UI。
- 单段请求必须有可配置超时并真正响应 `AbortSignal`；会话 stop/fail 后迟到响应不得产生事件。超时/取消的实现参照 `packages/tts/src/errors.ts` 的 `createRequestSignal` 形态，但**不 import `@answra/tts`**（agent 不依赖 TTS 包），在 agent 内写一份最小实现。
- 仅对连接失败和 5xx 做有限次数退避重试（例如一次），仍失败则上报 `retryable: true` 的 error；429 映射为可重试但不自动重试，避免限流时继续加压。重试不得重复投递同一 `chunkIndex` 的文本。
- 首版沿用 pump 的每会话串行链，先测量队列高水位与 P95；只有实测证明串行是瓶颈时，才评估每会话有限并行。不得无界并发上传。
- 云端按用户端点自己的计费口径；UI 只提示“按端点计费/可能有费用”，不接入 AnswraSite credit，也不新增第二套计费来源。

### 决策 6：先评测再改默认，不同时改 VAD

用 `examples/vad-asr-eval/` 在同一批 VAD 分段上比较本地与云端：

- 指标：CER（仅诊断）、逐段解码 P50/P95、`speech-end → chunk-final` 延迟、`turn-ready` 延迟、失败率、每分钟成本。
- 评测必须记录 provider、模型 ID/版本、端点环境、样本集与日期；同一段音频分别走两个 adapter，避免把 VAD 切分差异算到模型头上。harness 当前写死 `LocalParaformerAdapter`，需要先开出 provider 注入点。
- 若本地与云端 CER 接近，优先检查 VAD 强切、重叠去重、麦克风/loopback 质量，而不是继续换模型。
- 未完成评测前不把云端设为默认，也不对外宣称“更准”；默认保持 `local`。

### 决策 7：adapter 放在 agent 领域内，不新建独立包

首版把 `CloudSegmentTranscriptionAdapter` 放在 `apps/agent/src/interview/transcription/cloud/`，与 `local/adapter.ts` 平级；HTTP 请求由 agent utility process 发出，Key 按决策 4 注入。

- 理由：目前只有 interview 一个消费者；CLI 没有 ASR 领域，TTS 新建 `@answra/tts` 是因为合成要被 desktop/CLI 共用。ASR 没有第二个宿主，先建包会提前引入包边界、目录与架构白名单成本。
- 这**不违反** TTS Note 的“不与 TTS 合并、语音输入另立包”约束：本次没有碰 `@answra/tts`，也没有把 STT 塞进 TTS 包；若将来 `voice/`（会议助理）成为第二个消费者，再按同一份 `TranscriptionProvider` 契约提取独立包（`@answra/stt`），不改领域事件。
- 不把 HTTP 放进 desktop main 做反向代理：那样要新增 worker 往返帧、关联 ID、取消传播和超时对齐，改动面大于在 agent 内实现；也不引入 Electron/Node 内置到 adapter（`fetch` 通过选项注入，便于 mock）。

### 实施顺序

1. 建立本地基线，并让 `examples/vad-asr-eval/` 的 provider 可替换；选 2–3 个用户可用的 OpenAI 兼容转录端点，确认模型 ID、文件大小/时长限制、语言参数与隐私条款。
2. 解耦 seam：pump 消费 segment provider 端口，runtime 消费 provider source；本地模式行为与全部现有测试保持不变。
3. 实现 `CloudSegmentTranscriptionAdapter`，用假 HTTP server 做 contract tests（WAV 头/采样率/声道、multipart 字段、Bearer 鉴权、超时/取消、错误映射、迟到丢弃、重试不重复投递）。
4. 补 `packages/shared/src/asr` 与 `channels/asr.ts`、`packages/config` 的 `asr` 段、`@answra/credentials` 的 `asr-api-key:` 前缀、desktop 设置存储/IPC/reveal、preload bridge 与设置页分组；`workerTransport.ts` 按会话注入 provider 配置。
5. 跑同段评测并记录证据，再决定是否改默认值；streaming 另立 Note，不在本 Note 预设 partial 语义与 turn 行为。

## 模块边界

- `packages/shared`：只放 desktop↔renderer 需要的 provider 选择/状态 DTO、频道与环境变量名；不出现供应商 wire 类型、模型文件名或云端 ASR 事件结构。
- `apps/agent/src/interview/transcription/`：provider 端口与本地/云端 adapter；不导入 Electron、UI、config、credentials 或 `@answra/tts`；adapter 不触发回答。
- `apps/agent/src/interview/runtime.ts`：唯一组合点，只装配 provider source、pump、VAD、assembler、settler；不出现供应商分支或算法。
- `apps/agent/src/host.ts` / `worker/protocol.ts`：接收 desktop 注入的 BYO 配置与 Key；协议只放跨进程 DTO，不放供应商 SDK 类型；Key 不进日志。
- `apps/desktop/src/main/`：设置、`asr-api-key:` keychain、按会话配置注入、worker 启动；不做 ASR 请求、不解析转录语义。
- `packages/ui`：只显示识别方式、云端/本地状态、自填端点与服务端错误；默认不接触明文 Key，reveal 才读取，不决定 provider 行为。
- `examples/vad-asr-eval/`：独立评测 workspace，可引用生产 adapter，但生产代码不反向依赖评测脚本。

## 曾考虑的替代方案

- **自动 fallback（本地失败/低置信度自动上云，或云端失败自动回本地）：** 舍弃。当前本地 adapter 没有可信的置信度信号，低置信度无法可靠判定；静默切换会让同一段文本的来源不可追溯，并与现有模型来源“显式二选一”的产品语义冲突。若未来要做降级，必须把 provider 身份作为独立状态显式展示并单独提案。
- **让 pump 直接消费完整 `TranscriptionProvider` union：** 部分采纳。现在只有 segment 实现，直接接 union 会让 pump 承担未使用的 stream 分支；本 Note 用 segment-only 类型收窄，等 streaming adapter 真正落地再扩展。
- **首版直接上 streaming/WebSocket：** 舍弃。需要 provider 连接生命周期、重连、partial 合并、assembler 更新语义和 UI 预览策略，当前 assembler 还会丢弃 partial；先做 segment 能最快验证云端准确率与成本，延迟不达标再升级。
- **走 AnswraSite 网关 + 登录 token（原决策 4）：** 2026-11-29 用户明确否决——网关不做 ASR。网关现有 `/v1/stt` 只挂 Grok 分组并要求 `PlatformGrok`，`/v1/realtime` 也不对桌面语音开放；为它新增端点属于站点侧独立工作，不是本方案前置条件。[桌面端云端模型调用契约](2026-10-18-desktop-cloud-model-call-contract.md) 只作为“短时凭据按会话注入、不落盘不进 renderer”的形态参考，不复用能力位/额度体系。
- **把云端 ASR 放在 desktop main 代理（镜像 TTS）：** 舍弃。会新增 worker 往返帧、关联 ID、取消传播与超时对齐，而 agent 本身已是平台无关进程，可以直接发 `fetch`；TTS 放 main 是因为播放与 CLI 复用需要宿主库，ASR 没有这个需求（见决策 7）。
- **新建 `@answra/asr` / `@answra/stt` 包：** 暂缓。只有 interview 一个消费者，CLI 无 ASR；提前建包会引入包边界与架构白名单成本。待 `voice/` 成为第二消费者再提取，不改领域事件契约。
- **把 STT 合并进 `@answra/tts`：** 明确禁止。[TTS provider 架构](2026-11-28-tts-provider-architecture.md) 已写明语音输入是独立域；本次完全不碰 TTS 包。
- **只升级本地模型（SenseVoice、paraformer-large、Whisper）：** 保留为并行评估项，但不作为唯一路径。10-21 实测中 large 并未稳定优于 small，安装包体积与 CPU 性能差异也更大；本地模型仍有离线价值，但不能替代云端质量上限。
- **复用 10-16 的内网 Qwen HTTP 服务作为产品云端：** 舍弃。该服务无鉴权、无 TLS、地址不可控，只适用于受控开发验证；产品云端必须是用户显式配置的可鉴权端点，不能把内网地址打进发布包。
- **整场录音结束后一次上传：** 舍弃。与现有 VAD 分段、turn settle 和 barge-in 语义冲突，长音频限制和隐私风险也更大；继续以 VAD segment 为上传单位。
- **不区分 source，统一上传两路音频：** 舍弃。上传范围必须按 `interviewer`/`candidate` 明确，不能因为 provider 统一就顺手把当前产品未使用的音轨也发到第三方。

## 验收标准

- 可观察结果：用户能在设置中显式选择本地或自己配置的云端识别，并填 `baseUrl`/`model`/Key；当前会话使用哪种 provider 可见；首次启用云端有音频外发告知。云端失败时显示明确错误并停止该段转录，不静默改用本地；切换 provider 需要新会话，不能在同一 `sessionId` 内混用。
- 自动化验证：本地模式全部现有测试通过；云端 adapter contract tests 覆盖 WAV 头/采样率/声道、multipart 字段、Bearer 鉴权、超时/取消、401/413/429/5xx 映射、迟到响应丢弃、同段重试不重复投递；pump/runtime 测试证明 provider 可替换且 VAD/turn 行为不变。`packages/credentials` 测试断言 `asr-api-key:` 与 `tts-api-key:`、`local-model-api-key` 互不互通；断言日志与 IPC 返回值不含 Key。
- 评测验证：同一批 VAD segment 上输出本地与云端的 CER、解码 P50/P95、`speech-end → chunk-final`、`turn-ready`、失败率与成本；记录 provider/model/日期，证据可复现。
- 隐私验证：首次启用云端有明确告知；上传的 source 范围与产品决定一致；Key 不进 renderer（reveal 除外）、不进 argv/env/日志/盘；关闭云端后不再发出任何 ASR 网络请求。
- 需要的实机验证：至少一台 Windows 目标机用真实用户端点跑本地与云端各一轮，记录识别质量、延迟、断网/额度不足表现；未完成不迁入 `implemented/`。

## 风险

- **准确率风险仍是最高项**：云端模型可能改善字面识别，但 VAD 强切、重叠去重、麦克风/loopback 质量造成的语义丢失不会自动消失；必须用同段评测区分模型与分段问题。
- **延迟风险**：每段一次网络往返，4.5 秒段加排队可能超过现有 `turn-ready` 预期；首版串行 pump 还会放大双 source 的排队。若 P95 不达标，需要 streaming 或有限并行，但那会扩大改动面。
- **BYO 端点可用性风险**：用户填的端点可能不可用、改协议、限流或返回非标准错误；adapter 必须按响应校验而不是只看 HTTP 200，错误归一不能泄漏服务端原文或 Key。
- **成本不透明**：BYO 费用由用户自己的端点承担，客户端不能假装知道额度；UI 只提示“可能产生费用”，不接 AnswraSite credit。
- **网络与可用性**：云端模式依赖外网，断网、限流、供应商故障都会造成 transcript gap；显式错误比静默降级更重要，但用户体验需要产品文案配合。
- **隐私与合规**：面试音频包含个人信息，BYO 模式会把音频发到用户自填的第三方端点；必须有告知、明确的 source 范围与供应商数据处理条款，不能只在代码里加一个开关。
- **凭据风险**：用户 API Key 一旦进入 renderer、argv、日志或明文磁盘，泄露面会显著扩大；实施时必须复用 main 的 keychain 读取与按会话 worker 命令注入路径并加测试。
- **供应商锁定与模型漂移**：端点、模型 ID、分段大小限制和错误码可能变化；需要让用户可改模型 ID、在 adapter 边界归一化错误，并保留本地 provider 作为可选路径。
- **双路径维护**：本地与云端 adapter 共用同一 contract tests，否则两条路径的错误/取消语义会分叉；任何新 provider 都必须先过同一组测试。
- **重试重复**：云端请求重试可能造成同一 `chunkIndex` 文本重复或乱序；adapter 必须保证每段最多投递一个最终事件，pump 仍需按会话代次丢弃迟到结果。

## 验证证据

- 2026-10-21 本地基线：`examples/vad-asr-eval/` 在 AISHELL-1 S0002 上测得 paraformer-zh-small int8 对话口径 CER 3.09%、最大解码约 85 ms；同批 SenseVoice CER 8.02%、最大解码 275 ms。该数据只证明该样本集上的本地基线，不代表真实面试分布。详见[本地 ASR 路线与 Paraformer-zh-small int8 首选](2026-10-21-local-asr-paraformer-small.md)与 [VAD + ASR 评测](../../implemented/process/2026-10-21-vad-asr-eval-harness.md)。
- 2026-10-21 端到端延迟基线：真实 TEN VAD + repo segmenter + paraformer int8 在 68 秒连续流上，VAD RTF 0.0158、24 段、最长段就绪约 861 ms；说明 VAD 不是瓶颈，整段解码与静默闭合窗是当前延迟大头。详见[VAD 轮次延迟评测](../../implemented/testing/2026-10-21-vad-turn-latency-evaluation.md)。
- 2026-11-29 用户裁定：AnswraSite 网关不做 ASR，先支持用户配置自己的模型；本轮只更新本 Note。代码核对：`TranscriptionProvider` 的 segment 契约在 `apps/agent/src/interview/contracts.ts`，`TranscriptionPump` 当前绑定 `LocalParaformerAdapter`（`transcription/pump.ts:17,27`），`InterviewRuntime.loadRecognizer()` 是装配点（`runtime.ts:179-184`），desktop 注入点在 `workerTransport.ts:94-106`。TTS 的 keychain 与设置页形态见 [TTS provider 设置](../../implemented/feature/2026-11-28-tts-provider-settings.md)。
- 截至本提案，尚未实现云端 adapter，也没有同一批真实面试音频上的本地 vs 云端对比；上述数据只作为基线与评测口径，不作为“云端更准”的证据。
