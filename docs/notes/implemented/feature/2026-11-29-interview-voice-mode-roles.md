# Note：演练改为纯语音对话、辅助改为语音输入文本回复

状态：已实施

## 问题

面试两个模式的交互形态此前没有按产品意图收口：演练同时提供文本输入框、语音输入和自动朗读；辅助只有文本输入，既不能说话也不能发声。产品期望的分工是——演练就是一场语音面试，辅助则是用户口述面试官的问题、AI 只给文本建议。两套能力各接了一半，用户进演练仍会打字，进辅助想说话却没有麦克风。

## 影响表面

- 演练面板不再渲染文本输入框，原位置改为一条常驻波形（48 槽位实时电平），右侧麦克风是中断键，说话后自动发送；不显示「正在聆听」等说明文字；停止回复的入口仍在 header。
- 演练进入即自动开麦并持续监听，不再需要手动点麦克风；辅助保留点击开麦与文字输入框。
- header 里不再放演练的麦克风图标；辅助保留 header 麦克风与文字输入框。
- 辅助面板新增麦克风按钮，语音经同一采集/VAD/ASR 管线进入 `interview.coach`；保留文本输入与文本回复。
- 辅助不产生任何朗读：既没有自动 TTS 意图，也不显示「朗读」菜单项。
- 采集仍是单活动会话、仅 Windows；演练与辅助不会同时开麦。

## 涉及范围

- `packages/ui/src/components/panels/ChatPanel.tsx`：新增 `showComposer`，纯语音模式不渲染输入框；新增 `voiceComposer` 插槽承接底部音频输入框。
- `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`：麦克风按会话 ID 路由；演练隐藏文字输入框、在底部渲染波形音频输入框，并在 header 提供停止；`onAloud` 只在演练传入；提示文案更新为口述场景。
- `packages/ui/src/interview/voice/useInterviewMicrophone.ts`：新增 `levels` 滚动窗口、`INTERVIEW_INPUT_LEVEL_WINDOW` 与 `INTERVIEW_INPUT_LEVEL_GAIN` 常量；初版的 `autoStart` 已于 2026-12-04 移除。
- `apps/desktop/src/main/interview/interviewIpc.ts`：`Start` 白名单加入 `ActiveInterviewAssistConversationId`。
- `apps/agent/src/host.ts`：`InterviewRuntime.resolveApplication` 把辅助会话映射到 `interviewCoach`。
- 测试：`RehearsalMicrophone.test.tsx`（输入框显隐、辅助开麦、朗读菜单只在演练）、`interviewIpc.test.ts`（辅助会话允许采集）、`host.test.ts`（辅助语音落到 coach 而非演练 Bot）。
- 相关 Note：[面试演练的麦克风语音输入](../feature/2026-11-28-interview-rehearsal-microphone-input.md)、[演练 TTS](../../proposed/feature/2026-11-27-interview-rehearsal-tts.md)、[开麦前先停本地朗读](../bug-fix/2026-11-29-interview-tts-stop-open-mic-race.md)、[引导完成才自动开场](../bug-fix/2026-11-29-interview-opening-gated-by-onboarding.md)。

## 决定

1. **演练只保留语音**：隐藏输入框，不保留文本降级。演练面板只在引导完成后可达（`rehearsalStartedAt`），开场由 Agent 自动发起，因此不存在「不能打字又没人先开口」的空窗。
2. **停止回复单独成钮**：隐藏输入框会一起丢掉 composer 里的停止按钮，必须在 header 补回，否则语音演练中无法中止模型输出。
3. **辅助加语音但保持静默**：语音只进不出；`onAssistantReply` 仍只接在演练 application 上，UI 也不给辅助传 `onAloud`，两条路都保证「AI 文本回复」。
4. **语音会话按 ID 路由领域**：`interview-start` 带会话 ID，由 `resolveApplication` 决定落到 intake / coach / 演练；此前 coach 只在文本命令路径可达，语音路径会误落演练。
5. **复用同一采集管线**：辅助不另建 VAD/ASR/turn 链路，只放宽 IPC 白名单并改路由；单活动采集约束保留。
6. **音频输入框占底部位置**：`ChatPanel` 新增 `voiceComposer` 插槽，演练把唯一的 48 槽位波形放进这个插槽，和辅助的文字输入框出现在同一位置；波形右边放麦克风中断键。header 只留停止回复与模式切换，不再放演练麦克风。
7. **恢复被删掉的波形**：`6f721a3` 的全宽电平波形在 `3f9e8a2` 重做引导时被连带删除，只剩瞬时 `level`。现在 `useInterviewMicrophone` 按唯一常量 `INTERVIEW_INPUT_LEVEL_WINDOW` 维护滚动窗口，底部波形按同一常量铺满，不足时左侧补静默槽位。
8. **演练开场不自动开麦**（2026-12-04 修订）：进入演练、切模式、恢复历史会话都只恢复事实，不申请麦克风；用户点麦克风或「开始面试演练」才显式开始监听与开场。初版曾在挂载时自动 `start()`，因用户要求「进入面试模式不得自动思考/监听」而撤销，见[面试演练改为显式开场，清空保留会话身份](../bug-fix/2026-12-04-interview-explicit-rehearsal-begin-and-clear-identity.md)。
9. **底部只有一条波形、无解说文案**：删掉「正在聆听，说完自动发送给面试官…」以及麦克风图标/准备文案，波形本身就是监听状态的全部反馈；文字说明不属于音频输入框。
10. **波形右边是中断键**：持续监听中点击麦克风停止采集并调用 `chat.cancel()` 收掉当前回复，随时可以中断对话；辅助的 header 麦克风语义不变。
11. **显示增益让波形真的动**：worklet 给的是原始 RMS，日常说话只有零点零几，直接画高度几乎是一条虚线。用唯一常量 `INTERVIEW_INPUT_LEVEL_GAIN` 放大到槽位高度（原始电平数据不改写），说话时才有可见起伏。

## 曾考虑的替代方案

- **演练保留输入框作为兜底**：舍弃。用户明确要求「只有语音对话模式」；而且引导完成才进演练，麦克风不可用时错误已有可操作文案，不需要文本兜底。
- **辅助也自动朗读**：舍弃。用户要「AI 文本回复」；辅助场景常处于真实面试中，发声会干扰。
- **辅助保留手动朗读按钮**：舍弃。用户选择「完全不发声」，连手动入口一并移除。
- **为辅助另建一套语音管线**：舍弃。采集/VAD/ASR/turn 已经按会话 ID 泛化，复制一套会产生双真相源和第二个单活动冲突点。
- **把辅助语音伪装成演练消息**：舍弃。会让 `interview.coach` 的 prompt 与工具授权失效，回答不再是「基于本人经历的建议」。
- **麦克风留在 header、底部留空**：舍弃。用户看不出 header 图标的用途，底部空白又让人以为不能语音对话；音频输入框必须出现在原本输入框的位置。
- **手动点麦克风再开始监听**：舍弃。用户要的是进入演练就一直听；语音模式里的手动步骤是多余的。
- **只显示瞬时电平条**：舍弃。`3f9e8a2` 删掉波形后只剩一个瞬时值，看不到声音起伏；波动必须来自 48 槽位滚动窗口。
- **波形下方再放一行状态文案**：舍弃。用户看不懂「正在聆听」是什么意思，音频输入框只要一条波形和右侧中断键。
- **直接画原始 RMS**：舍弃。裸值只有零点零几，槽位高度几乎不变；必须在展示侧做唯一增益。

## 后果与防回退

- 隐藏输入框后，任何依赖 composer 的交互（引用回复、附件、清空入口）在演练都不可用；后续要给演练加这类能力必须显式放在 `voiceComposer` 插槽或 header，不能假设输入框还在。
- 演练底部语音条由 `ChatPanel` 的 `voiceComposer` 插槽渲染；新增纯语音面板必须传该插槽，否则底部会空白。
- 辅助的「不发声」靠两处共同保证：Agent 不发 TTS 意图、UI 不传 `onAloud`。只改其中一处会重新出声。
- `interview-start` 的白名单按会话 ID 控制；新增可语音的面试会话必须同时更新白名单与 `resolveApplication`，否则会被拒或落错领域。
- 语音启用的是既有 hash 资源与 Windows-only 采集；打包版入口刚打开，worklet 路径、48 kHz 设备与 VAD 阈值仍未真机验收。

## 验证

- `packages/ui/test/interview/RehearsalMicrophone.test.tsx`：演练无「输入消息」输入框、辅助有；底部只有 48 槽位波形、无「正在聆听」文案，右侧麦克风是中断键；波形高度按增益放大；辅助开麦时用辅助会话 ID 调 `stopTts`；朗读菜单项只在演练出现。
- `packages/ui/test/interview/useInterviewMicrophone.test.tsx`：`autoStart` 自动开麦；电平窗口有界并丢最旧样本。
- `apps/desktop/test/interviewIpc.test.ts`：辅助会话 ID 通过 `Start` 白名单并转给 `agent.startInterview`。
- `apps/agent/test/worker/host.test.ts`：辅助会话的语音转写落到 `interview.coach`，不落演练 Bot。
- `pnpm notes:check` 与 `pnpm verify` 结果见提交记录；实机语音效果仍需 Windows + 真实 Key 验收。
