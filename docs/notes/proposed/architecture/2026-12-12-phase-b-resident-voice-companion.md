# Note：第二阶段——把语音提升为常驻能力，并支持桌面宠物入口

状态：提案

## 实施记录（2026-12-12）

按决策更新，已落地的是「可复用语音层」，不含任何窗口：

- 中立契约与媒体管线上提至 `apps/agent/src/voice/`：`contracts.ts`、`input/{ingress,pcmFrameValidator,vad,transcription,turns}`；`interview/contracts.ts` 只保留领域事件与 agent 输入，并再导出中立类型。
- 新增 `VoiceSession`（持有管线与 `bargeEpoch`）、`InterviewVoiceTarget`（领域端口适配）、`SpeechProjector`（按 `VoiceSurface` 策略投影 `tts-speak`，去掉 `host.ts` 的 rehearsal 硬编码）。打断仍是 abort TTS → cancel Turn → 采集不动。
- worker 线协议新增 `voice-*`（`voice-start/stop/capture-ready/capture-failed/audio-frame/input-signal/event/audio-credit`），`interview-*` 保留为兼容别名；desktop worker host 同时投影两种事件帧。
- 验证：`pnpm typecheck` 全绿；完整 `pnpm test` 全绿（agent 1287 → 1293，desktop 的 worker 传输助手同步改用 `voice-*` 正帧）；新增策略朗读、打断静音、代际递增、target 委派、`voice-*` 往返测试。实机外放验收仍待用户执行，不得据此宣称 Phase A/B 已验收。

## 决策更新（2026-12-12，用户评审后确认）

用户重新界定范围，本提案中的「桌面宠物入口」暂不实施：

- **不做宠物模式**：对话面板较大、需常开才能对话，体验不好；未来可能支持悬浮功能条再演进为桌面宠物，但当前「还没想好怎么做」，暂缓。
- **不做唤醒词**：常驻倾听暂不需要叫名字。
- **语音按会话归属**：正常进行哪个会话，就在哪个会话里语音交流；不引入全局、跨会话的常驻监听。
- **不做闲置点击穿透**：无此需求。
- **抓屏保护保留**：仍沿用隐身模式的 `stealth-only` 策略。

因此，本提案里 `companion` 窗口角色、`pinned` 生命周期、`CompanionWindowApp`、点击穿透部分**全部移除/暂缓**。近期实际工作收敛为：把媒体管线提升为 `voice/` 能力层并去掉 `host.ts` 对 rehearsal 的硬编码，让任意活动会话都能用语音（主体见 [可复用语音对话机制](2026-12-12-reusable-voice-conversation.md)）。麦克风仍由活动会话的面板持有，关闭面板即停止采集（与已验收的修复一致）。

> 以下原始提案保留作未来做宠物时的设计参考，但上述决策优先；标注为「宠物」的部分当前不实施。

## 问题

[可复用语音对话机制](2026-12-12-reusable-voice-conversation.md) 的 Phase A 已把「开口打断 + 外放回声门控 + 逐帧朗读」接进面试演练，但它仍是**面板绑定**的：麦克风与播放都挂在 `InterviewTextChatPanel`（`packages/ui/src/interview/chat/InterviewTextChatPanel.tsx` L84–103），面板卸载即停采，`useInterviewMicrophone` 自己是完整实现。

用户提出下一步产品形态：某个模式（如普通对话）的语音应当**常驻**——桌面上有一个可对话的「宠物」窗口，随时倾听、不依附面板，关掉面板不该停掉语音。这要求的不只是加一个窗口，而是把采集生命周期从 React 组件里搬到 `VoiceSession`，让面板与宠物窗口只是同一会话的两种投影。

同时确认了倾听模型（与 airi 源码一致）：**常驻的只有本地 VAD，不是 ASR**。airi `hearing.ts:288–311` 有 `always-on / push-to-talk / wake-word` 三种模式，`always-on` 才让 VAD 语音开启输入；`attempt.ts:181` 的 `provider.transcribe({ audio: capture.stream })` 只在一次 utterance 开始时调用。静音/低音量根本不产生 ASR 请求。常驻宠物必须沿用这个形状，不能把麦克风流一直传给云端。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/voice/`：从 2 个文件扩为完整能力层；`apps/agent/src/interview/{audio,vad,transcription,turns}/` 的媒体管线整体上提到 `voice/input/`。
  - `apps/agent/src/host.ts`、`worker/protocol.ts`：改为 `voice-*` 命令/帧接线，`interview-*` 保留别名。
  - `packages/shared/src/channels/voice.ts`、`bridge.ts`：新增 renderer↔main 契约。
  - `apps/desktop/src/main/voice/`：新增采集/IPC 服务；`windowSurfaceRegistry.ts` 新增 `companion` 角色与控制器。
  - `packages/ui/src/voice/`、`app/CompanionWindowApp.tsx`：`useVoiceConversation` 提到常驻根，`useInterviewMicrophone` 退为薄封装。
- 进程/协议/持久化表面：新增 worker `voice-*` 与 renderer `VoiceChannels`；不改 `SessionItemStore`/`SessionFrameBus` 的写入顺序与 `seq` 分配；不新增 SQLite 表；`TtsSpeakIntent` 继续复用，不新增 TTS 协议。
- 相关 Note：[可复用语音对话机制](2026-12-12-reusable-voice-conversation.md)、[声明式 Surface 系统](2026-11-11-declarative-surface-system.md)、[窗口 Surface 生命周期](../../implemented/architecture/2026-10-14-window-surface-lifecycle.md)、[面板切走后单活动采集卡死](../../implemented/bug-fix/2026-12-12-interview-capture-stuck-after-panel-switch.md)、[启动中途收起面板后麦克风仍被占用](../../implemented/bug-fix/2026-12-12-interview-capture-leaks-after-unmount.md)。

## 模块边界

- `apps/agent/src/voice/`：唯一与模式无关的语音能力层；只依赖 `core` 与端口，不 import `interview`/`conversation`。
- `apps/agent/src/interview/`：只保留领域 prompt、Agent、Application、`InterviewVoiceTarget` 适配；不再持有媒体管线。
- `packages/shared`：只放 `voice-*` 的跨进程 DTO、频道与状态词汇；不放 VAD/ASR/provider 内部类型。
- `apps/desktop/src/main`：采集、播放参考、回声证据、窗口与 IPC 校验；不做 VAD/ASR/打断策略。
- `packages/ui`：麦克风/播放适配与状态投影；不判断 provider、不决定打断、不解析工具输出。
- 依赖方向：`ui → shared`、`desktop → shared + agent`；`agent` 不 import Electron/UI；新增目录不新建 workspace 包（避免 exports 与成环成本）。

## 提案

### 1. 目标目录树

```text
apps/agent/src/
  voice/                              # 能力层（现有 policy.ts / echoGate.ts 留下）
    index.ts                          # 对外公开出口
    contracts.ts                      # VoiceTarget / VoiceState / VoiceEvent / ListenMode
    session.ts                        # VoiceSession：输入/输出状态机 + bargeEpoch + 代际丢弃
    projector.ts                      # SpeechProjector：live text-delta → tts-speak
    policy.ts                         # 扩展：按 surface + listenMode 给出策略
    echoGate.ts                       # 扩展：加播放状态输入、边界两窗确认
    input/                            # 从 interview/ 整体上提（机械移动 + 导入更新）
      ingress.ts  frameValidator.ts
      vad/{config,engine,detector,segmenter,pipeline}.ts
      transcription/{providerSource,pump,segmentRules,transcriptEvents}.ts
      transcription/local/{adapter,recognizerPort}.ts
      turns/{assembler,settler}.ts
    targets/interview.ts              # InterviewVoiceTarget → InterviewApplication
  host.ts                             # 只接线：voice-* 命令 → VoiceSession → target
  worker/protocol.ts                  # 新增 voice-* 命令/帧；interview-* 保留别名
packages/shared/src/
  channels/voice.ts                   # VoiceChannels + VoiceChannelMap（新增）
  channels.ts                         # 聚合入口加 voice
  bridge.ts                           # DesktopBridge 加 voice 面
  voice/contracts.ts                  # 跨进程 DTO：VoiceState / VoiceEvent / ListenMode
apps/desktop/src/main/
  voice/{voiceCaptureService,voiceIpc}.ts    # 单活动采集、IPC 校验、帧转发
  window/companionWindowController.ts        # 常驻窗口（新增 role）
  windowSurfaceRegistry.ts                   # 注册 companion role + 策略
  window.ts                                  # 接线
apps/desktop/src/renderer/main.tsx           # ?surface=companion → CompanionWindowApp
packages/ui/src/
  voice/{useVoiceConversation,VoiceSurface,listenMode}.ts(x)
  app/CompanionWindowApp.tsx                 # 宠物窗口根
  interview/voice/useInterviewMicrophone.ts  # 退为 useVoiceConversation 的薄封装
  interview/chat/InterviewTextChatPanel.tsx  # 改用 useVoiceConversation
```

不新建 workspace 包：`voice` 是 agent 运行时能力，不是独立宿主；`pnpm architecture:check` 的深导入/成环/平台隔离规则对新目录同样生效。

### 2. 倾听与 ASR 门控（对齐 airi）

- `VoiceSession` 常驻持有 `voice/input` 管线；**本地 VAD 一直跑**（16kHz、100ms 帧、credit 窗口），静音只产出电平与回声证据，不触发 ASR。
- `ListenMode` 三态：`always-on`（VAD onset 直接开输入）/ `push-to-talk`（按住才采集）/ `wake-word`（本地唤醒词才开输入）。默认建议 `always-on`，由策略表显式配置，不靠会话 ID 前缀猜。
- 只在 VAD 接受一次 utterance 且回声门控放行时，才为该 utterance 开一个 ASR 段序列；静音尾块按既有 `isUntranscribableTail` 收口。费用与网络用量按 utterance 计，不随常驻时长线性增长。
- `echoGate` 增加播放状态输入与边界两窗确认；`getSettings().echoCancellation` 仍只作诊断，不作门控前提。

### 3. VoiceSession 与打断

- 输入 `idle | listening | settling | submitting`、输出 `silent | generating | speaking` 两条独立状态；`bargeEpoch` 每次打断递增，`turn-settled` 捕获 epoch，迟到结果按代际丢弃。
- 开口顺序固定：abort TTS → cancel model Turn → 采集/VAD/ASR 不动；沿用 300ms pre-roll。`SpeechProjector` 接管 `host.ts` 里写死 rehearsal 的 TTS 投影，被打断的 `text-delta` 不补读。
- `VoiceTarget` 端口：`submitUserTurn(text, turns)` / `cancelReply(turnId)` / `waitForReply(turnId)` / `onError(...)`。Phase B 只实现 `InterviewVoiceTarget`；conversation/meeting 留到 Phase C，不预留空实现。

### 4. 协议与 UI 接线

- worker 新增 `voice-start/stop/capture-ready/capture-failed/audio-frame/audio-credit/input-signal` 与 `voice-state/voice-event` 帧；`interview-*` 改为转发别名，避免一次性破坏现有演练。
- `packages/shared/src/channels/voice.ts` 定义 renderer↔main 的 Start/Stop/AudioFrame/InputSignal/State/Event/Mute；`TtsChannels` 不变。
- `useVoiceConversation` 必须挂在 **`FloatingBarApp` 根**（主窗口常驻、永远挂载），这样面板开合不影响麦克风；宠物窗口只投影状态与发命令，不自己持有 MediaStream。
- 宠物窗口复用 `windowSurfaceRegistry` 的 always-on-top/非激活/抓屏保护策略，新增 `companion` role；`pinned` 生命周期要真正实现（现有 `spec.ts` 声明了但无 preset/宿主支持），不套用 `ephemeral` 的自动 dismiss。

### 5. 迁移顺序（每步独立可验证）

1. 机械上提媒体管线到 `voice/input/`，导入与测试随迁，行为不变。
2. 加 `VoiceTarget` + `InterviewVoiceTarget`，把 TTS 投影从 `host.ts` 移到 `voice/projector.ts`，去掉 rehearsal 硬编码，加 `bargeEpoch`。
3. 加 worker `voice-*` 与 shared `VoiceChannels`，`interview-*` 转别名；desktop `voice/` 服务接管采集与 IPC。
4. `useVoiceConversation` 上提到常驻根，`useInterviewMicrophone` 退为薄封装；面板与宠物共用 `VoiceSurface` 投影。
5. 新增 `companion` 窗口与 `CompanionWindowApp`，接 `pinned` 生命周期与静音/停止控制。
6. Phase C 再接 conversation/meeting target（本次不做）。

### 需用户确认的决策（未定不写代码）

1. 宠物默认倾听模式：`always-on`（走过去就能说，推荐）还是 `wake-word`（叫名字才听）还是 `push-to-talk`。影响策略表、UI 状态与唤醒词资源。
2. 麦克风归属 renderer：主窗口 `FloatingBarApp` 根（推荐，已常驻）还是宠物窗口自身。前者需要一条命令中继，后者会在宠物窗口关闭时丢流。
3. 闲置点击穿透：是否启用 `setIgnoreMouseEvents(true)`（现有代码无点击穿透实现）；启用后如何恢复交互。
4. 宠物窗口抓屏保护：沿用 `stealth-only`（截图时隐藏，推荐）还是 `never`。

## 曾考虑的替代方案

- **只新增一个宠物窗口，语音仍挂在面板：** 舍弃。面板卸载就会停采/泄漏，正是用户已遇到的 bug；常驻必须先把生命周期移出 React 组件。
- **把麦克风流一直传给云端 ASR：** 舍弃。费用与隐私不可接受；airi 证明本地 VAD + 按 utterance 开 ASR 才是常驻正解。
- **新建 `@answra/voice` workspace 包：** 舍弃。voice 是 agent 运行时能力，不是独立宿主；新包要补 exports、防成环，收益为零。
- **让宠物窗口自己持有 MediaStream：** 舍弃。窗口关闭/重建会丢流，且无法与面板共享同一会话；改为主窗口常驻根持有。
- **一次性删掉 `interview-*` 协议：** 舍弃。演练正在实机验收，别名能让 Phase B 与 Phase A 并存；迁移完成后再单独清理。
- **把 `pinned` 当成已有能力直接依赖：** 舍弃。`spec.ts` 只声明了枚举，没有 preset、没有宿主支持；必须先补实现，否则宠物关不掉或留残留窗口。

## 验收标准

- 可观察结果：
  - 打开宠物后关掉所有面板，语音会话仍在；说一句能得到回复，Windows 麦克风指示器由用户可见的静音/停止控制明确对应。
  - 静音/低音量时不产生 ASR 请求（用请求计数或日志验证）；只有被 VAD 接受且门控放行的 utterance 才产生转录。
  - AI 朗读时插话 300–400ms 内停声，首 300ms 不丢；连续 10 分钟无自打断/自回复（外放、不戴耳机）。
  - 面板与宠物窗口显示同一份输入/输出状态，任一关闭都不改变另一方的会话事实。
- 自动化验证：
  - fake ports：VAD 静音不触发 `voice-start` ASR；onset → abort TTS + cancel reply + 输入继续；`bargeEpoch` 变化后迟到 `text-delta` 不产生 TTS。
  - worker host：`voice-*` 命令往返、别名兼容、`voice-state` 状态投影。
  - UI：`useVoiceConversation` 在根挂载/卸载的采集生命周期；宠物与面板投影一致；停止后麦克风资源全部释放。
- 实机验证：Windows 11 + 普通扬声器，宠物常驻 10 分钟，覆盖 `always-on`/`wake-word`（若选）、静默、朗读中插话、关面板、关宠物。

## 风险

- 超级 `.md` 提案与 Phase A 现状有偏差：`VoiceSession`/`VoiceTarget`/`SpeechProjector`/`bargeEpoch` 在代码里都还不存在；本提案是目标，不是已交付事实。
- 麦克风归属 renderer 的决策若选错，会重现面板泄漏类问题；主窗口常驻根是已验证的挂载点。
- 常驻 always-on 的云 ASR 成本虽按 utterance 计，但误唤醒（外放回声、电视声）会放大费用；门控必须设备无关且经实机校准。
- `pinned` 生命周期、点击穿透、抓屏保护三者叠加会影响 z-order 与截图流程；`windowSurfaceRegistry` 的 `prepareToShow` 与 fail-closed 规则必须保持不变。
- 媒体管线上提是机械移动，但影响面大；每一步都要有「迁移前后行为一致」的测试锚点，禁止在移动中顺手改语义。
