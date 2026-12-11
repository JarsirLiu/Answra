# @answra/asr

宿主无关的语音转录核心：协议适配器、音频封装、编排策略与错误归一。

## 边界

- 只依赖 `@answra/shared`；不 import `electron`、`node:` 内置、Agent、config、credentials 或 `@answra/tts`。
- 只接收已解密的 `apiKey`；不读 keychain、不读配置文件、不写盘。
- 不播放、不触发回答；只把一段音频转成文本。
- 音频输入是与协议无关的裸 PCM；WAV 封装与 Base64 属于 wire 格式，留在协议适配器。

## 用法

```ts
import { createAsrRecognizer } from "@answra/asr";

const recognizer = createAsrRecognizer("mimo-chat-audio", {
  baseUrl: "https://api.xiaomimimo.com/v1",
  model: "mimo-v2.5-asr",
  apiKey,
});

const result = await recognizer.transcribe({
  audio: { pcm, sampleRate: 16000, channels: 1 },
  language: "zh",
  signal,
});
```

## 协议与厂商

- **协议（Protocol）**是 wire 格式，数量少且稳定：`openai-transcriptions`、`mimo-chat-audio`、`deepseek-asr`。每个协议一个 adapter 文件，只负责音频封装、请求构造、鉴权头、响应解析与错误归一。
- **厂商（Provider）**是一条配置数据：`id` + `label` + `protocol` + `baseUrl` + `model`。预设在 `packages/shared/src/asr/catalog.ts`，不是运行时解析源。
- 同一协议的多家厂商共用 adapter；新增一家只改 catalog 一行，新增一种 wire 格式才加 adapter 文件 + 注册表一行 + 枚举一个值。

## 待实机确认

MiMo-V2.5-ASR 官方文档未给响应示例。`mimoChatAudio.ts` 按 OpenAI chat completion 惯例解析 `choices[].message.content` 并做多形状兜底；真实端点字段必须在实机验证中锁定后收敛，不能长期依赖兜底。
