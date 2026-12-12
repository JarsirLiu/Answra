# Note：接入 DeepSeek 语音识别（第三种云端 ASR 协议）

状态：已实施

## 问题

云端 ASR 首批只有两种 wire 形状：OpenAI 兼容的 `openai-transcriptions` 与 MiMo 的 `mimo-chat-audio`。实际使用中，同一段清晰中文在 MiMo 与本地 paraformer 上的转录结果几乎一致，用户希望在设置页能直接选 DeepSeek 的语音识别，用自己的 Key 做对比与备选。

DeepSeek 的 ASR 端点与两者都不同，直接复用现有 adapter 不成立：

- `POST https://api.deepseek.com/v1/tools/asr`，`multipart/form-data` 的 `file` 字段，字段名不是 `audio`，也没有 `/audio/transcriptions` 路径；
- 请求体没有 `model`、没有 `language`、没有 `response_format`，语种由音频内容自动识别；
- 鉴权是 `Authorization: Bearer`；
- 响应是扁平 `{ request_id, text, duration_ms }`；错误码含 `408`、`504`（超时）与 `413`（超 8 MiB）。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/asr/contracts.ts`：`ASR_PROTOCOLS` 增加 `deepseek-asr`。
  - `packages/shared/src/asr/catalog.ts`：新增 `deepseek` 预设（`https://api.deepseek.com/v1` + `model: "deepseek-asr"` 占位）。
  - `packages/asr/src/protocols/deepseekAsr.ts`：新增协议 adapter；`packages/asr/src/registry.ts` 注册一行。
  - `packages/ui/src/asr/labels.ts`：自定义模式的协议按钮加「DeepSeek 转录」。
  - `packages/asr/src/README.md`：协议清单同步。
- UI/进程/协议/持久化表面：设置 →「语音识别」供应商下拉多一个 DeepSeek ASR；`config.json:asr.provider` 形状不变；keychain account 仍是 `asr-api-key:deepseek`；`interview-start` 的 `transcription` DTO 不变，无需改 desktop/agent 接线。
- 相关 Note：[云端 ASR 多协议 provider 架构](../../proposed/architecture/2026-11-11-cloud-asr-provider.md)（本 Note 只是新增一个协议 adapter 与目录项，不改变其按会话装配、显式不 fallback 的边界）。

## 决定

### 1. 新协议 `deepseek-asr`，不与 OpenAI 兼容协议合并

`packages/asr/src/protocols/deepseekAsr.ts`：

- 端点：`{baseUrl}/tools/asr`，预设 baseUrl 已含 `/v1`，与 MiMo 的拼接约定一致；
- 请求：WAV 16-bit mono 封进 `file`，只带 `Authorization: Bearer <key>`，不发送 `model` 与 `language`；
- 上限：文档 8 MiB，adapter 按 `8 * 1024 * 1024` 拒绝超长（比共享默认 10 MiB 保守）；时长上限 120 秒由 VAD 段长天然满足；
- 能力声明：`supportsLanguageHint: false`、`languages: []`（空数组即自动检测，符合 shared 契约语义）；
- 响应：只读 `text`，字段缺失或非字符串按 `provider-error` 处理；字段存在但为空串表示这一段没有可识别语音，返回空转录（后续由 assembler 作为空 chunk-final 处理，2026-12-12 修复见[长段语音因空转录被整段丢弃](../bug-fix/2026-12-12-interview-long-utterance-dropped-on-empty-asr.md)）；HTTP 错误走共享 `httpStatusError`（`408`/`504` → `timeout`、`413` → `audio-too-long`、`429`/`5xx` → `provider-unavailable`）。

### 2. 目录模型字段是占位，不进请求

`AsrProviderConfig.model` 是既有配置形状的必填项，DeepSeek 端点不接收模型参数，因此目录给 `model: "deepseek-asr"` 仅作占位；adapter 明确不发送该字段。不为此放宽 `packages/config` 的必填校验，避免影响已保存的 MiMo/OpenAI 配置。

### 3. 目录入口与 Key 页面

目录新增 `id: "deepseek"`、`label: "DeepSeek ASR"`、`apiKeyUrl: "https://platform.deepseek.com/api_keys"`；品牌图标复用 `packages/ui/src/providerIcons.tsx` 已存在的 DeepSeek 图标，无需新增依赖。

## 影响表面

- 用户行为：供应商下拉出现「DeepSeek ASR」；选中后只需填 Key（端点与模型由目录固定）；保存/清除提示不变。
- 协议：新增一种 wire 形状，不改变现有两种 adapter 的请求与解析。
- 持久化与凭据：`config.json` 结构不变；切换厂商仍由 `AsrSettingsStore.syncCredential` 清理旧 id 的 Key。
- 计费与网络：音频直连用户自填端点（`api.deepseek.com`），与既有 BYO Key 行为一致。

## 曾考虑的替代方案

- **把 DeepSeek 当作「自定义 + OpenAI 转录协议」：** 舍弃。路径是 `/tools/asr` 而非 `/audio/transcriptions`，且 OpenAI adapter 会发送 `model`/`response_format`，端点不接受；用户无法填出可用组合。
- **把 DeepSeek 归入 `mimo-chat-audio`（Data URL + chat/completions）：** 舍弃。DeepSeek 是 multipart 文件上传，不是 chat 消息；硬套会构造出无效请求。
- **放宽 `model` 为可选以匹配「无语种/无模型」端点：** 舍弃。`model` 是既有配置与 UI 的必填项，为一家的端点形状改公共契约会影响所有已保存配置；占位值 + adapter 不发字段成本更低。
- **复用 10 MiB 共享上限：** 舍弃。文档明确 8 MiB，超限会得到 `413`；提前按文档拒绝能让错误在本地归类为 `audio-too-long`。

## 后果与防回退

- `FACTORIES` 是 `Record<AsrProtocol, AsrProviderFactory>`：新增协议值不补 adapter 会直接类型报错，registry 测试遍历 `ASR_PROTOCOLS` 构造全部协议，防止只加枚举不加实现。
- 目录测试要求每个 `ASR_PROTOCOLS` 至少有一条预设，且 `apiKeyUrl` 必须是 https；新增 `deepseek` 查找断言锁住协议映射。
- adapter 测试锁定 wire 格式：URL 必须是 `/v1/tools/asr`、Bearer 头、`file` 为 `audio/wav` 且请求体不含 `language`/`model`、`text` 去空白、8 MiB 上限与状态码映射。
- 线上文案不出现「模型选择」等 DeepSeek 不存在的概念；`model` 只作为配置占位保留。

## 验证

- `pnpm --filter @answra/asr test`：新增 `deepseekAsr` 5 个用例通过，registry 用例覆盖全部协议。
- `pnpm --filter @answra/shared test -- test/asr`：目录协议覆盖与 `deepseek` 查找通过。
- `pnpm --filter @answra/ui test -- test/asr`：供应商表单与设置分组用例通过（新增目录项不影响既有断言）。
- `pnpm --filter @answra/asr typecheck`、`pnpm --filter @answra/shared typecheck`、`pnpm --filter @answra/ui typecheck` 通过。
- 需要的实机验证：用真实 DeepSeek Key 在设置页保存后开始一次语音会话，确认转录文本与计费来自 `api.deepseek.com`；本轮未做真实端点抓包，响应字段以官方文档 `{ request_id, text, duration_ms }` 为准。
