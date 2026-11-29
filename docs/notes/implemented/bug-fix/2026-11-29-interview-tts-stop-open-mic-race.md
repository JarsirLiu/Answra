# Note：开麦打断朗读改为先本地停播再停合成

状态：已实施

## 问题

演练模式点击「开始语音输入」时，面板调用 `platform.stopTts(...)` 后立即开麦。但 preload 的 `stopTts` 是 fire-and-forget（`ipcRenderer.invoke` 后立刻返回 `void`），主进程真正停掉合成与推送要等 IPC 回包；渲染层本地已经入队的音频帧会继续播完，于是出现「一边读面试官问题一边采集用户语音」的叠声。取消发送和切换演练/辅助模式也走同一条 fire-and-forget 路径，有同样的短暂残留。

## 涉及范围

- `packages/ui/src/tts/useTtsPlayback.ts`：把已有的内部 `stop()` 暴露成公开契约。
- `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`：新增唯一 `stopSpeech(id)`，同步停本地播放后再发 IPC；开麦走它。
- `packages/ui/src/interview/chat/useInterviewTextChat.ts`：取消与模式切换清理改为调用注入的 `stopSpeech`，不再直接调 `platform.stopTts`。
- `apps/desktop/src/main/tts/ttsService.ts`：加 stop 代际，丢弃在 keychain 读取期间被 stop 掉的排队意图。
- 测试：`RehearsalMicrophone.test.tsx` 断言本地停播发生在 IPC 之前；`ttsService.test.ts` 新增「stop 发生在 keychain 读取期间时不补播」。
- 相关 Note：[演练麦克风](../feature/2026-11-28-interview-rehearsal-microphone-input.md)（记录了 `stopTts` 异步竞态风险）、[演练 TTS](../../proposed/feature/2026-11-27-interview-rehearsal-tts.md)、[语音不打断回复](../bug-fix/2026-11-08-interview-voice-does-not-interrupt-reply.md)。

## 决定

1. **打断必须两端同时停**：renderer 同步清本地队列，main 停合成与新推送；只做一端会留下叠声或补播。
2. **停止入口唯一**：renderer 所有停声路径统一走 `stopSpeech`，不再散落 `platform.stopTts` 调用。
3. **停止要有代际**：main 用递增代际让排队中的意图失效，而不是依赖「stop 时 `auto` map 里已有对象」这一前提。
4. **不为修竞态改 bridge 契约**：`stopTts` 保持 fire-and-forget，开麦延迟不绑定 IPC/keychain 耗时。

## 根因

两层各自有正确但不同步的停止路径：

1. renderer 的 `useTtsPlayback` 只在收到 `onTtsStopped` 事件时清队列并 `pause()` 当前音频；而 `stopTts` 的 IPC 回包是异步的，这段窗口里本地仍在播。
2. main 的 `TtsService.handleIntent` 把意图串成 `intentChain`，`processIntent` 里 `await resolveTargetFrom()` 会读 OS keychain。如果 stop 发生在这次 await 期间，此时 `auto` map 还是空的，stop 什么也 abort 不到；keychain 返回后 `startAuto()` 才新建合成流，反而在 stop 之后补播。

只修其中一层都不足以消除竞态。

## 修复

1. **先本地同步停播**：`useTtsPlayback` 暴露 `stop()`，它会清空队列、解除事件回调、`audio.pause()`、撤销 Blob URL。面板的 `stopSpeech(id)` 先调它，再调 `platform.stopTts({ conversationId: id })`。
2. **统一 renderer 的停止入口**：开麦、取消、模式切换/关闭都走同一个 `stopSpeech`，不再有绕过本地停播的第三处 `platform.stopTts`。
3. **main 侧代际失效**：`TtsService` 维护 `generation`，`handleIntent` 入队时捕获、`stop()` 与 `dispose()` 时递增；`processIntent` 在开始处和 keychain await 之后各校验一次，过期意图直接返回，不建合成流、不做失败提示。
4. **保持 `stopTts` 的 void 契约不变**：不把它改成需要 await 的 Promise。即使主进程停得再快，本地已入队的音频也只能由本地同步清掉；把等待塞进开麦路径会拖慢用户手势。

## 曾考虑的替代方案

- **把 `stopTts` 改成 `Promise<void>` 并 await 后再开麦**：舍弃。改跨包契约收益有限——主进程回包不代表 renderer 本地队列已清，仍要本地 `stop()`；且会把 keychain/IPC 延迟计入开麦延迟。
- **只靠 `onTtsStopped` 事件清队列**：舍弃。这正是竞态本身；事件到达前音频已经播了。
- **开麦时只调 `tts.stop()`、不通知主进程**：舍弃。主进程会继续合成并推帧，本地队列清完又被新帧填满；必须两端都停。
- **在 main 用 `Map<conversationId, generation>` 做细粒度失效**：舍弃。自动朗读只有演练一个会话会产生意图，手动朗读走独立的 `speak()` 链；全局代际已经够用，细粒度 map 只会多一处状态。
- **去掉 fire-and-forget，开麦前等 `onTtsStopped`**：舍弃。事件可能在开麦手势之后才到，反而把竞态变成卡住麦克风。

## 后果与防回退

- 任何新增的 renderer 侧停声路径都必须经过 `stopSpeech`；不要直接调 `platform.stopTts`，否则本地队列不会被清。
- `TtsService` 新增意图处理时必须在 keychain await 之后再校验代际，不能只在函数入口校验。
- `stopTts` 仍然是 fire-and-forget，这是有意选择；不能用「它返回 void」推断主进程已经停干净。
- 本地 `stop()` 是幂等的，`onTtsStopped` 到达后会再清一次，这是正常路径，不是重复 bug。

## 验证

- `packages/ui/test/interview/RehearsalMicrophone.test.tsx`：点击开麦时断言本地 `stop()` 调用一次，且调用顺序早于 `bridge.stopTts`；辅助模式仍不触发。
- `apps/desktop/test/tts/ttsService.test.ts`：用可控 keychain Promise 让意图停在 await 上，触发 stop 后释放 keychain，断言没有发起合成、没有音频帧。
- 既有「aborts in-flight synthesis and broadcasts stop」「manual 先停再播」用例保持通过。
- 真机叠声体验（Windows + 真实 TTS Key）仍未验收，本 Note 只证明代码路径的顺序与失效语义。
