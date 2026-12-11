# Note：面板切走后单活动采集卡死，回来开不了麦

状态：已实施

## 问题

面试演练/辅助里点开麦克风后，切到设置或别的面板，再切回面试，语音识别不再工作；严重时之后每次点麦克风都失败，只能重启应用。

「切到别的面板就停采」本身是既有设计（离开面板收口麦克风），问题在于**在会话还没建立完成的窗口内切走**：收口没有把这段采集交回主进程，主进程的单活动采集会永久停在 `starting`。

## 涉及范围

- `packages/ui/src/interview/voice/useInterviewMicrophone.ts`：运行收口（`stop`）与启动被放弃的路径。
- `apps/desktop/src/main/interview/interviewCaptureService.ts`：单活动采集的接管规则。
- 测试：`packages/ui/test/interview/useInterviewMicrophone.test.tsx`、`apps/desktop/test/interviewCaptureService.test.ts`。
- 不改：切面板仍会停采（隐私边界不变），也不改 VAD/ASR/转向结算。
- 相关 Note：[面试演练的麦克风语音输入](../feature/2026-11-28-interview-rehearsal-microphone-input.md)、[制作面试分身的麦克风输入](../feature/2026-11-28-interview-intake-microphone-input.md)。

## 根因

`useInterviewMicrophone.start` 先发起 `startInterview` 与 `getUserMedia`，两者都完成后才有 `run.sessionId`。面板在 `starting` 期间卸载时：

1. 卸载收口 `stop()` 看到 `run.sessionId` 为空，跳过 `stopInterview`；
2. 启动流程随后拿到 `sessionId`，检测到 `run.cancelled` 只做本地清理并 `return`，同样不通知主进程。

于是主进程 `InterviewCaptureService.active` 一直停在 `starting`，`start()` 用 `/面试语音采集已经启动/` 挡住后续每一次开麦；Agent 侧对应的音频会话也没有收口。

## 修复

渲染层：把「交回 agent 会话」抽成单次承诺 `releaseSession(run)`。

- `stop()` 不再只看当前 `sessionId`，而是等 `run.sessionPromise` 落地后再 `stopInterview`，迟到返回的会话也会被收口；
- `start()` 的四个 `cancelled / runRef 不匹配` 提前返回点统一改为「清理 + `releaseSession`」；
- `releasePromise` 去重，`stop` 与启动放弃路径不会重复发同一会话的 IPC。

主进程：单活动采集允许被新一次开麦接管。

- `ActiveCapture` 记录 `started`（Agent 启动完成信号）；
- `start()` 先 `releaseUnfinished()`：若已有活动采集，等它启动落定后再 `stopInterview`，然后建立新会话；
- 不再用「已经启动」硬拒绝，避免面板收口尚未到达时用户点麦克风就得到一个无法自愈的错误。

先等启动落定再停是硬要求：Agent 的 `interview-start` 与 `interview-stop` 是并发分派的，stop 抢在 start 之前到达会让旧音频会话在 Agent 侧残留，之后的 `audio.start` 会报「已有活动会话」。

## 决定

保留「面板卸载即停采」的产品行为，只修收口缺口和接管路径。渲染层负责把自己创建的会话交回，主进程负责保证单活动采集不被上一段未被收口的采集永久占用。

## 影响表面

- 用户：切走再回来，点麦克风即可继续；不会再有「回来后再也开不了」的永久卡死。
- 隐私：面板不可见时麦克风仍然停止，不新增后台录音。
- 协议/持久化：无新增频道，不改 transcript、Turn 与 ASR 配置。

## 曾考虑的替代方案

- **只修渲染层收口，不动主进程：** 舍弃。面板卸载到 `sessionPromise` 落定之间若用户已经点回麦克风，主进程仍会用「已经启动」拒绝一次；用户必须再点一次，体验仍是「坏了」。
- **主进程直接停掉活动采集再启动，不等 `started`：** 舍弃。stop 可能与 Agent 侧还在执行的 start 交叉，留下未收口的音频会话，下一次 `audio.start` 直接失败。
- **切面板时保持面试面板常驻、麦克风继续工作：** 本次明确不做。那会让面板不可见时仍在录音，属于产品与隐私决策，需要单独确认。
- **把「已经启动」错误改成更友好的文案：** 舍弃。错误本身可以消除，不应只改提示。

## 后果与防回退

- `releaseSession` 只由运行所属的渲染层调用；`stopInterview` 的具体 sessionId 必须来自本 run 的 `sessionPromise`，不得用会话 ID 或全局状态代替。
- 主进程 `releaseUnfinished` 必须先 `await previous.started` 再 `stopInterview`；删掉这个等待会重新引入 Agent 侧启动/停止交叉。
- 新 start 接管的是「上一段已无发起方的采集」；不要把它扩展成允许多面板同时开麦，渲染层的单 run 约束仍需保留。
- 测试固定两个方向：迟到的 `sessionId` 必须被 `stopInterview`；接管时旧会话必须先于新 `startInterview` 被停止。

## 验证

- `pnpm --filter @answra/ui test -- test/interview/useInterviewMicrophone.test.tsx`：11 个用例通过（新增「stop 后迟到 session 交回主进程」）。
- `pnpm --filter @answra/desktop test -- test/interviewCaptureService.test.ts`：4 个用例通过（新增「接管未收口采集」并断言 stop 早于第二次 start）。
- 待实机复验：点麦克风后立刻切到设置再切回，点麦克风应直接恢复，终端不再出现「面试语音采集已经启动」。worker 与 main 是启动时打包，验证前需重启 `pnpm dev`。
