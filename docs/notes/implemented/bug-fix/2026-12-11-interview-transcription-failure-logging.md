# Note：语音识别失败在终端留下可诊断日志

状态：已实施

## 问题

2026-12-11 实际使用中出现「说话完全没反应、也不发消息」，随后又自行恢复。排查后确认麦克风采集正常（界面波形来自渲染层实时 RMS），问题落在 VAD 之后的转录环节：云端 ASR 请求短时失败（超时、429、503 等）时，转录管线只产出 `transcript-event` 的 `error` 事件。

但 desktop 侧目前没有 `agentService.onInterviewEvent` 的订阅者（见 [面试转录宿主接线](../feature/2026-10-21-interview-transcription-host-wiring.md)），所以错误事件既不显示也不落日志。用户看到的现象与「麦克风没工作」完全一样，无法判断是网络、Key、额度还是服务端故障。

## 涉及范围

- 代码/模块：`apps/agent/src/host.ts` 的 `emitInterviewEvent`（worker 事件唯一出口）。
- 测试：`apps/agent/test/worker/host.test.ts`（失败转录事件与日志断言）。
- 表面：仅 agent worker 的 stderr；worker 的 stdout/stderr 已由 `apps/desktop/src/main/agent/agentWorkerHost.ts` 转发到主进程控制台。
- 相关 Note：[云端 ASR 多协议 provider 架构](../../proposed/architecture/2026-11-11-cloud-asr-provider.md)、[面试转录宿主接线](../feature/2026-10-21-interview-transcription-host-wiring.md)、[接入 DeepSeek 语音识别](../feature/2026-12-11-deepseek-asr-provider.md)。

## 根因

`InterviewRuntime` 把转录失败归一化为 `transcript-event` + `kind: "error"`，经 `toInterviewWorkerEvent` 发给 desktop main；但 main 只把该帧分发给 `agentWorkerHost` 的监听器集合，仓库内没有任何地方订阅，renderer 也不展示。错误被完整保留却没有出口，属于「显式失败语义存在、可观测性缺失」。

## 修复

在 `emitInterviewEvent` 写传输帧之前判断：

```ts
if (event.type === "transcript-event" && event.event.kind === "error") {
  console.warn("[interview-transcription] segment failed", {
    sessionId: event.event.sessionId,
    code: event.event.code,
    retryable: event.event.retryable,
  });
}
```

- 只记录会话 ID、稳定错误码与可重试性；不打印 Key、音频、请求体或响应正文。
- 仍然照常投递原事件，不改变重试与 turn 语义，也不把失败降级成静默。
- 放在组合根而非 adapter：本地 adapter 已有自己的解码日志，云端错误码在这里统一可见。

## 决定

转录失败保持既有事件语义不变，只在 worker 组合根增加一行结构化日志，把失败原因送到开发者可见的终端；不新增 renderer 提示、不改变重试与 turn 结算，也不做任何静默降级。日志字段固定为 `sessionId`、`code`、`retryable`，禁止加入 Key、音频与响应正文。

## 影响表面

- 开发态：云端 ASR 失败时，运行 `pnpm dev` 的终端会出现 `[interview-transcription] segment failed { sessionId, code, retryable }`，可直接区分 `unauthorized`、`timeout`、`provider-unavailable` 等。
- 用户界面：不变，仍不显示转录错误（本次明确不增加 UI 提示）。
- 打包态：没有终端，日志不可见；这是本次有意接受的边界。

## 曾考虑的替代方案

- **在演练面板显示失败提示：** 用户本次明确选择只加终端日志；且 renderer 尚无 interview 事件通道，需要新增 IPC 与 UI 状态，留到确有需要时再做。
- **在 `providerSource` / 各 adapter 里打日志：** 会分散到本地与云端两条路径，重复且容易漏；组合根是事件必经的唯一出口。
- **在 desktop main 订阅并记录：** main 同样没有消费者接线，且日志仍会丢在 main；worker stderr 已转发到同一控制台，直接在本进程记录更贴近失败点。
- **记录完整错误对象：** 舍弃。响应正文与请求细节可能包含用户内容或密钥，只保留稳定码与会话 ID。

## 后果与防回退

- 日志字段只用稳定词汇（`TranscriptionErrorCode`），后续错误码扩展不需要改日志格式。
- 日志不改变事件流：`host.test.ts` 新增用例同时断言 `transcript-event` 仍被投递、`console.warn` 收到 `provider-error` 与 `retryable: true`，防止把日志写成「只记录不上报」。
- 不记录 Key/音频/正文是硬约束；新增诊断字段前先确认不含 secret 与用户内容。

## 验证

- `pnpm --filter @answra/agent test -- test/worker/host.test.ts`：29 个用例通过（含新增的失败转录日志用例）。
- `pnpm --filter @answra/agent typecheck` 通过。
- 需要的实机验证：重启 `pnpm dev` 后用一次失败请求（如断网或错误 Key）确认终端出现该日志行。
