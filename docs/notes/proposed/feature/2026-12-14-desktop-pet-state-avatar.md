# Note：桌面形象与工作状态桌宠

状态：提案

> P0 已实施，实际取舍见[桌面形象与工作状态桌宠 P0](../../implemented/feature/2026-12-14-desktop-pet-p0.md)。本 Note 继续承载 P1/P2 的未完成方案。

## 问题

Answra 目前只有“悬浮条 + 面板”一个交互表面。用户把助手放在桌面顶部，真正工作时却切到别的应用里；助手是在思考、正在调用工具、已经答完还是失败，只有打开面板才能看到。截图答题和面试两个场景尤其明显：截图后等待模型、面试中持续监听，用户都需要一个不用切回 Answra 就能感知的状态指示。

现有实现已经把运行状态投影在面板内部，离开面板后事实仍然存在（`activeTurnId`、message/tool part 状态、连接状态、`interview.voice`），但没有一个常驻、低干扰、跨应用的展示面。系统通知只能表达“完成/失败”，无法表达“正在做什么、做到哪一步”，而且容易把内容带进通知，不适合面试与共享屏幕场景。

仓库已经具备实现桌宠的大部分基础设施：透明无边框窗口、非激活展示、位置持久化、工作区钳制、隐身上的捕获保护、类型化 IPC 与纯投影（见 `surfaceWindowController.ts`、`windowSurfaceRegistry.ts`、`conversationView.ts`）。缺少的是一个显式的“形象表面”及其状态契约，而不是另一套运行时。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/channels/pet.ts`、`packages/shared/src/channels.ts`、`packages/shared/src/bridge.ts`：`PetChannels`、`PetState`、`PetView`、`PetAction` 与 Bridge 方法
  - `apps/desktop/src/main/pet/`：窗口 controller、状态 store、主进程服务与 IPC
  - `apps/desktop/src/main/windowSurfaceRegistry.ts`、`window.ts`、`index.ts`：新增 `pet` 窗口角色、状态广播与启停 wiring
  - `apps/desktop/src/main/tray.ts`：托盘图标与显示/隐藏/退出菜单（当前仓库没有托盘）
  - `apps/desktop/src/preload/index.ts`、`apps/desktop/src/renderer/main.tsx`：桥方法与 `?surface=pet` 路由
  - `packages/ui/src/pet/`：`PetWindowApp`、`PetStage`、内置 pack、纯函数 `derivePetView`
  - `packages/ui/src/app/FloatingBarApp.tsx`、`ChatFeaturePanel.tsx`：把已有活动状态汇总为 `PetView` 并发布
  - `packages/ui/src/components/panels/SettingsPanel.tsx`：新增“桌面形象”设置分组
  - `packages/ui/test/`：状态优先级、防抖、降级映射与 pack 校验测试
- UI/进程/协议/持久化表面：
  - 新增独立原生窗口角色 `pet`，复用 `windowSurfaceRegistry` 的层级、非激活与捕获保护策略
  - 新增 `answra:pet:*` 频道与 Bridge 方法；主进程校验状态枚举、强度范围与动作白名单
  - 新增本地持久化：`appData/Answra/pet/state.json` 保存位置、尺寸、形象包与开关；不保存任何对话内容
  - 默认关闭，由设置或托盘显式开启；开启后与悬浮条并存，不互斥
- 相关 Note：
  - [原生窗口生命周期与共享策略注册](../../implemented/architecture/2026-10-14-window-surface-lifecycle.md)
  - [悬浮表面视觉契约](../../implemented/architecture/2026-10-11-floating-surface-visual-contract.md)
  - [声明式浮窗系统 P0](../../implemented/architecture/2026-11-11-declarative-surface-p0.md)
  - [声明式浮窗系统提案](../architecture/2026-11-11-declarative-surface-system.md)
  - [面试模式持续监听与回答建议](2026-10-12-live-interview-assistant.md)
  - [Electron 捕获保护兼容性](../../implemented/bug-fix/2026-10-11-electron-capture-protection-compatibility.md)

## 提案

### 1. 定位：状态化身，不是玩具

桌宠的职责是“让用户不用看终端或面板就知道助手在干什么”，因此定位为状态化身：

- 只表达有限状态：空闲、在听、思考、执行工具、回复、等待、完成、出错、离线。
- 交互只保留四个：单击打开当前模式面板、右键菜单（截图提问/设置/隐藏；切换形象放 P2）、拖动。双击不触发截图，避免误触。
- 不做爬窗口、分身、扔来扔去等 Shimeji 式行为；不抢焦点、不弹内容通知。
- 与悬浮条并存。P1 再评估“收起为桌宠”的极简模式，而不是 P0 就替换主界面。

面试模式是它的第二个落点：同一套 `listening` / `thinking` / `speaking` 状态可以复用给面试分身，避免以后为“会动的形象”再做一套窗口与状态。

### 2. 状态契约与派生

`PetState` 是纯 UI 投影词汇，不进入 `packages/shared/src/schema/` 的 Agent 事实目录：

```text
offline | idle | listening | thinking | working | replying | waiting | done | error | speaking
```

| 状态 | 事实来源 | 建议表现 |
| --- | --- | --- |
| `offline` | `connection.status` 为 `connecting` / `reconnecting` / `unavailable` | 趴下、断线小图标 |
| `idle` | 已连接且无活动 Turn | 呼吸、眨眼、低频待机 |
| `listening` | `interview.voice.starting` / `interview.voice.active` | 耳朵亮、声波、轻微前倾 |
| `thinking` | 有 `activeTurnId`，尚无文本/工具；`reasoning` 正在流式 | 思考气泡、歪头 |
| `working` | tool part 的 `state` 为 `pending` / `running` | 敲键盘、翻文件 |
| `replying` | 文本 part 流式（`text-delta`） | 口型、手势 |
| `waiting` | `sendPending` 或 Turn 排队 | 看时钟、等待姿态 |
| `done` | Turn `completed` | 短暂庆祝 1.5–2 秒后回 `idle` |
| `error` | Turn 失败、`tool-error`、`errorText` | 冒汗、红点，保持到下一次运行或点击 |
| `speaking`（P1） | TTS 正在播放 | 口型、点头 |

派生规则：

- 优先级：`offline > error > listening > working > thinking > replying > waiting > done > idle`。
- 普通状态最短停留 300–500ms；`done` 只停 1.5–2 秒；`error` 常驻。没有防抖的宠物会在“思考→读文件→思考”之间抽动。
- 气泡只放本地静态白名单短句，绝不下发 prompt、代码、路径、URL 或工具输出。状态文案由渲染器按 `state` 本地映射，IPC 不传自由文本。
- 状态降级：形象包缺少某个状态时按固定表回退（例如 `waiting → thinking`、`speaking → replying`），不允许渲染器自己猜。

`derivePetView` 是 `packages/ui` 中的纯函数，输入是根组件已经持有的既有句柄，不读 store、不订阅频道：

```text
FloatingBarApp
  ├─ 当前 mode
  ├─ connection
  ├─ answer（截图答题句柄）
  ├─ interview.voice
  ├─ replyPhase / featureSlot
  └─ chatActivity（ChatFeaturePanel 上报的既有状态）
        ↓ derivePetView（纯函数 + 防抖）
      PetView { state, intensity? }
```

`ChatFeaturePanel` 只需要把 `activeTurnId`、`activeMessageId`、`sendPending`、`replyActivities`、`replyError` 等已有字段回调给根组件，不新建全局 store，也不把 `useGeneralChat` 整体上提。

### 3. 数据流与所有权

```text
主窗口 renderer（唯一 fold 与派生）
  └─ PetView ──IPC publish──> main petService
                                ├─ 校验枚举/强度
                                ├─ 分配单调 revision
                                ├─ 广播给 pet 窗口
                                └─ 转发动作回主窗口
pet 窗口 ──点击动作──> main petService ──> 主窗口（打开面板/截图/设置）
```

- 主窗口 renderer 是唯一的状态派生 writer；它已经拥有模式、会话视图、截图答题、面试语音和连接状态。
- main 只做信任边界与窗口生命周期，不 fold transcript、不推导业务状态；`PetView` 由 main 重新盖 revision，防止渲染器乱序覆盖。
- pet 窗口是纯渲染器，不订阅 `SnapshotChanged` / `LiveFrame`，不读 transcript，也不发 Agent 命令。
- 如果 pet 窗口在状态到达前就绪，先保持隐藏或 `idle`，由 main 缓存最后一次 `PetView` 并在 `ready-to-show` 后补发。
- “收起为桌宠”模式只隐藏主窗口，不卸载主窗口 renderer；若未来允许销毁主窗口，必须把派生上提到共享纯函数模块，不能让桌宠悄悄停摆。

### 4. 窗口与交互

新增 `pet` 原生窗口角色，策略为 `alwaysOnTop: "floating"`、`nonActivating: "always"`、`skipTaskbar: true`；Windows 上创建为 `focusable: false`，用 `showInactive()` 展示，右键菜单使用 Electron 原生 `Menu.popup`。这样点击桌宠不会把焦点从用户正在用的应用抢走。

- 点击穿透：默认 `setIgnoreMouseEvents(true, { forward: true })`，渲染器在指针移动时做命中测试，命中角色或气泡时才关闭穿透。P0 用包围盒，P1 再上 alpha 掩码。
- 拖动：P0 在角色本体上用 `-webkit-app-region: drag`，点击入口放在气泡与右下角按钮，避免拖动吞掉单击；若实机确认非激活窗口上不可靠，退回 pointerdown + `screen.getCursorScreenPoint()` 轮询（阈值 4px）。
- 位置：独立 `pet/state.json` 保存坐标与尺寸，复用 `clampWindowBoundsToWorkArea`；默认放在主屏右下角工作区内，多显示器按 `screen.getDisplayMatching` 处理。
- 捕获保护：登记 `captureProtection: "stealth-only"`、`failClosed: true`。隐身开启时桌宠不进入系统捕获；捕获保护不可用时宁可隐藏，也不把助手暴露在共享屏幕里。
- 截图排除：自有截图通过 `desktopCapturer` 取屏，桌宠会被截进去。截图期间直接隐藏 pet 窗口，结束后恢复；不要只依赖 `stealth-only` 捕获保护，因为它只在隐身开启时生效。
- 全屏应用：前台应用进入全屏时隐藏桌宠（P1），避免覆盖视频、游戏和演示。
- 托盘：新增托盘图标，菜单至少包含显示/隐藏桌宠、打开对话、设置、退出；没有托盘时，收起悬浮条后用户将失去恢复入口。
- 安静模式与 reduced motion：关闭气泡、降低帧率或只做静态帧切换；设置项与 `prefers-reduced-motion` 同时生效。

### 5. 形象资产与渲染

P0 实际采用生成位图帧 + `setTimeout` 逐帧播放（取舍见实施 Note）：单状态 2~3 帧、每帧自带时长，渲染层只读生成出来的帧表。后续若要做换皮/多动作长序列，再升级为精灵图集（sprite atlas）+ CSS steps 或 canvas 帧动画：

- `PetPack` 契约包含 `id`、`name`、舞台尺寸、锚点、`state → 帧序列`、`fps`、`loop`、命中区以及状态回退表。P0 的 `PetFrameSet`（`durations` + `frames`）是它的最小子集，不含 id、锚点与命中区。
- 像素风使用 `image-rendering: pixelated`、`imageSmoothingEnabled = false`；非像素风按 2x DPR 渲染。
- 空闲动画 8–12fps，活动动画不超过 30fps；窗口不可见、被遮挡或系统休眠时暂停 rAF；每帧直接写 canvas 或切换 CSS，不用 React state 驱动逐帧。P0 尚未做可见性与遮挡暂停。
- 气泡是窗口的一部分，窗口尺寸为“角色 + 气泡预留区”，避免气泡被原生窗口裁切。
- P0 只打包内置形象，自定义皮肤包放 P2（`pet-pack.json` + appData 资源目录），不提前设计商店或下载链路。
- Live2D / VRM 只作为后续适配器，不进入 P0；模型与素材的再分发许可必须先确认。

### 6. 动作白名单

`PetAction` 只允许语义化动作，不允许 UI 或命令直通：

```text
open      打开当前模式对应的面板
capture   触发截图提问
settings  打开设置
quiet     P1：切换安静模式
```

main 校验动作白名单后转发给主窗口，由主窗口复用现有的 `openPanel` / `triggerScreenshot` / 设置入口；桌宠窗口不直接调用 Agent、不改会话、不写文件。

### 7. 分阶段

- P0（已实施）：`pet` 窗口 + 一套内置位图帧形象 + 根组件派生与发布 + 单击打开/右键菜单截图 + 拖动与位置记忆 + 设置开关 + 捕获保护 + 截图排除 + 托盘。设置页只保留开关；P0 初期用于审阅形象的十状态预览网格已在 2026-12-14 删除。
- P1：面试 `listening`、TTS `speaking`、静态状态气泡、alpha 命中测试、全屏隐藏、尺寸/透明度/安静模式、“收起为桌宠”。
- P2：自定义皮肤包、Live2D/VRM 适配器、接 `@answra/task-center` 的任务队列状态、多会话/多 Bot 聚合。

## 影响表面

- 用户可见：新增一个默认关闭的常驻桌宠窗口；设置面板新增“桌面形象”分组；新增托盘入口；开启后聊天、截图答题与面试的运行状态会以动作形式出现在桌面上。未开启时现有交互完全不变。
- 窗口与层级：新增 `pet` 原生窗口角色，参与 `windowSurfaceRegistry` 的置顶、非激活、捕获保护与 fail-closed 策略；不改变主窗口、回复窗和声明式浮窗的现有策略。
- 隐私与隐身：桌宠始终走捕获保护；气泡不含任何模型内容或工具输出；截图期间必须排除自身。
- 性能：新增一个持续动画的透明窗口，需要暂停策略、帧率上限与电量/CPU 预算；不改变 Agent、模型调用和持久化。
- 协议与存储：新增 `answra:pet:*` 频道与 `pet/state.json`；不新增 Agent 命令、worker 帧或 transcript 字段，不读写会话数据库。

## 曾考虑的替代方案

- **Live2D 优先：** 表现力、视线、物理和口型最好，也是多数桌面宠物的选择；但 Cubism runtime/SDK 与模型授权、moc3 版本绑定、CPU/GPU 开销和素材管线都会把 P0 拖长。P0 先用精灵图集验证产品价值，面试分身明确后再评估 Live2D 适配器。
- **把桌宠做进主窗口：** 复用现有 renderer 最省事，但透明穿透、窗口尺寸/拖动与焦点策略会和悬浮条冲突，还会让已经稳定的主窗口承担两套布局。采用独立 `pet` 窗口，只复用窗口配方与位置钳制。
- **pet 窗口自行订阅 snapshot/frames 并折叠：** 回复窗有独立会话可以自折叠，但桌宠不知道“当前模式/当前活动会话”，会引入第二套 fold 和状态漂移，还会重复订阅全量帧。P0 由主窗口派生后发布；只有未来做多会话/任务中心时再重新评估。
- **完全用桌宠替换悬浮条：** 桌宠适合环境状态，不适合文字输入、面板、键盘操作与可访问性；P0 会同时损失主界面能力。保留悬浮条，P1 只做可选的“收起为桌宠”。
- **用系统通知或托盘状态图标代替桌宠：** 通知只能表达离散事件，且会把内容带进通知；托盘图标无法表达持续动作。托盘仍然保留，但只作为控制入口，不承担状态叙事。

## 验收标准

- 可观察结果：
  - 设置中开启后，桌宠出现在主屏右下角工作区内，重启后位置与尺寸保持。
  - 不打开面板也能看到聊天/截图答题/面试的状态变化：思考、执行工具、回复、完成、失败、离线。
  - 单击打开当前模式面板，右键菜单可截图提问/设置/隐藏，拖动不误触单击；双击不做任何额外动作。
  - 透明区域点击穿透到下方应用，点击桌宠不抢走前台应用焦点。
  - 隐身开启后共享屏幕看不到桌宠；自有截图不包含桌宠。
  - 托盘可显示/隐藏桌宠、打开对话、进入设置和退出。
- 自动化验证：
  - `derivePetView` 的优先级、最短停留、`done` 超时、状态回退表单测。
  - `PetView` / `PetAction` 的枚举校验与主进程白名单测试。
  - 窗口位置/尺寸 clamp 与多屏边界单测。
  - 形象包状态覆盖与回退映射校验。
- 需要的实机验证（Windows 11）：
  - 非激活窗口点击、穿透、拖动在隐身开启/关闭两种状态下都可靠；这是仓库里声明式浮窗曾经踩过的坑，必须先做 spike。
  - 多显示器、不同 DPI、任务栏位置变化后的位置恢复。
  - 前台全屏应用、Teams/腾讯会议等共享屏幕、Windows 截图工具下的可见性。
  - 连续空闲 8 小时的 CPU/内存与动画稳定性，给出实测数字后再写进实现 Note。

## 风险

- 非激活窗口的点击可靠性在 Windows 上受 HWND 样式与层级影响，声明式浮窗曾在隐身下出现点击不可靠；桌宠必须先实机验证，必要时退回“非隐身可聚焦、隐身不抢焦点”的折中。
- 捕获保护 API 在部分系统版本不可用；`failClosed` 会隐藏桌宠，用户可能误以为功能坏了，需要在设置里给出可观察的失败提示。
- 自有截图与共享屏幕是两条不同的捕获路径，必须分别验证；只做一条会留下隐私缺口。
- 状态抖动、气泡内容泄漏、动画电量消耗和素材授权都是常见返工点；防抖、静态文案白名单、帧率上限和原创素材要在 P0 就定死。
- 桌宠窗口增加常驻 renderer 与托盘，会改变应用退出/恢复路径；需要确认关闭主窗口、单实例锁与托盘退出的行为一致。
- “收起为桌宠”若隐藏主窗口，后台节流可能影响状态推送与动画；必须确认 IPC 仍可达，并保留一条从桌宠恢复主窗口的明确入口。
