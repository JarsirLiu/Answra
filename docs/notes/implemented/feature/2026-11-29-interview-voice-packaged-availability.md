# Note：面试语音在打包版按发布功能位开放

状态：已实施

## 问题

面试语音链路（制作分身麦克风、演练麦克风、TTS 朗读）在代码上已经闭环，但 preload 把 `interviewAvailable` 写成 `!isPackaged`，导致所有安装包——包括随 full profile 一起分发了 `resources/vad` 与 `resources/asr` 的内部包——一律把面试入口渲染成「暂不支持」。资源白带、功能不可达，用户拿到安装包后无法使用语音模式。

## 影响表面

- 仅影响桌面 renderer 是否显示面试入口；不改 Agent 会话语义、采集协议、TTS 链路或 UI 组件本身。
- full profile 安装包：从「面试入口关闭」变为「与开发态一致，可使用文本与语音」。
- answer profile 安装包：继续隐藏面试入口（`release-profiles.json` 的 `exclude` 含 `interview`，`extraResources` 为空，没有 VAD/ASR 资源）。
- 浏览器预览/测试环境：`interviewAvailable` 可缺省，调用方仍按可用处理。

## 涉及范围

- `packages/shared/src/release.ts`：新增 `isInterviewAvailable(isPackaged, features)`，规则为「开发态始终可用；打包态看 `interview` 功能位」。
- `packages/shared/src/index.ts`、`packages/shared/src/bridge.ts`：导出该函数并更新 `interviewAvailable` 的契约注释。
- `packages/shared/test/release/availability.test.ts`：验证开发态不受 profile 影响、打包态只看功能位。
- `apps/desktop/src/preload/index.ts`、`apps/desktop/src/preload/global.d.ts`：从构建期注入的 `releaseManifest` 派生能力位，不再从 `isPackaged` 推导。
- 相关 Note：[独立面试窗口提案](../../proposed/architecture/2026-11-12-interview-window.md)（曾要求拆开「窗口可用 / 本地 ASR 可用」）、[演练麦克风](../feature/2026-11-28-interview-rehearsal-microphone-input.md)、[制作分身麦克风](../feature/2026-11-28-interview-intake-microphone-input.md)、[演练 TTS](../../proposed/feature/2026-11-27-interview-rehearsal-tts.md)。

## 决定

1. **能力来自发布清单，不来自 `isPackaged`**。复用与 `isLocalModelAvailable` 相同的模式：开发态始终开放，打包态由 `features.includes("interview")` 决定。
2. **复用已有的 `interview` 功能位**，不新增「interview-voice」之类的独立 ID。full profile 同时分发 VAD/ASR 资源，answer profile 两者都排除，因此这一个功能位与资源可用性天然一致；再拆一个位会产生两套可能互相矛盾的真相。
3. **保留 bridge 的 `interviewAvailable` 字段**。它在编译期 `__ANSWRA_FEATURE_INTERVIEW__` 之外提供运行时能力信号，且测试可以注入；删掉它是无收益的跨包契约破坏。
4. **不打开 answer 包**。answer profile 明确 `exclude: ["interview"]` 且没有任何本地 ASR 资源，强行开放只会 fail-closed。

## 曾考虑的替代方案

- **直接删掉 `interviewAvailable`，UI 只看 `__ANSWRA_FEATURE_INTERVIEW__`**：舍弃。能达成同样的显示结果，但失去运行时可注入的能力位，也让「编译期功能」和「运行时资源能力」重新糊在一起；后续要区分两者时没有落点。
- **给 full profile 加 `interview-voice` 独立功能位**：舍弃。与已有 `interview` 位重复，且资源分发仍跟着 `interview` 走，两个位可能漂移。
- **由主进程经 argv 下发能力位**：舍弃。`additionalArguments` 已在下发打包态，但发布清单本来就在构建期注入 preload bundle，再走一遍 argv 只是多一跳、多一个可以不同步的地方。
- **所有打包版一律开放**：舍弃。answer 包没有 ASR 资源，开放后语音会直接失败；而且 answer 是明确裁剪过的发布形态。

## 后果与防回退

- 新增发布 profile 时，若包含 `interview` 却不带 VAD/ASR 资源，会开放一个必然失败的语音入口；`profiles:check` 与打包输入审计需覆盖资源一致性，不能只靠这条判定。
- 这只解决「入口可达」，不等于语音已验收：worklet 打包路径、48 kHz 设备、VAD/ASR 阈值、TTS Key 仍待 Windows 真机验证。
- 不要再把 `isPackaged` 当作面试功能的判据；开发态与打包态的差异只应通过发布清单表达。

## 验证

- `packages/shared/test/release/availability.test.ts`：断言开发态在空功能集与 answer 功能集下都可用，打包态仅在含 `interview` 时可用。
- `pnpm notes:check` 与 `pnpm verify`：见提交记录；typecheck 覆盖 preload 新增的 manifest 声明与 shared 导出。
- 真机验证不在本 Note 范围内：full 安装包的实际语音效果需按 TTS/麦克风 Note 的验收清单补证据后才能声称完成。
