# Note：桌面形象与工作状态桌宠 P0

状态：已实施

## 问题

悬浮条只能表达“助手在这里”，无法表达“助手正在做什么”。截图答题、聊天和面试进行中，用户切到别的应用后只能重新打开面板确认进度；系统通知又只能表达完成/失败，还可能把内容带进通知。

提案见[桌面形象与工作状态桌宠](../../proposed/feature/2026-12-14-desktop-pet-state-avatar.md)。本 Note 记录 P0 的实际交付：独立 `pet` 窗口、既有事实派生、位图帧形象、设置开关、截图排除与托盘入口；P1（面试监听、TTS 说话、alpha 命中、全屏隐藏）和 P2（多帧动画、Live2D/VRM）仍留在提案。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/channels/pet.ts`、`channels.ts`、`bridge.ts`、`index.ts`
  - `apps/desktop/src/main/pet/`：`petStateStore`、`petWindowController`、`petService`、`petIpc`、`petTray`
  - `apps/desktop/src/main/window.ts`、`windowSurfaceRegistry.ts`、`capture/captureIpc.ts`、`index.ts`
  - `apps/desktop/src/preload/index.ts`、`apps/desktop/src/renderer/main.tsx`
  - `packages/ui/src/pet/`：`petView`、`usePetPresentation`、`usePetController`、`usePetPublisher`、`PetStage`、`PetWindowApp`、`PetWindow.css`、`frames/*.png`
  - `packages/ui/src/app/FloatingBarApp.tsx`、`ChatFeaturePanel.tsx`
  - `packages/ui/src/components/panels/PetSettingsGroup.tsx`、`SettingsPanel.tsx`
  - `scripts/pet-assets/`：`sensenova-pet.mjs`（出图）、`process.mjs`（抠图归一化并生成帧表）、`png.mjs`（无依赖 PNG 编解码）、`frame-specs.mjs`（帧序列与播放节奏的唯一源）、`frames.config.json`（每状态缩放/偏移校正）
  - `packages/ui/src/pet/frames/index.ts` 是 `process.mjs` 的生成物；原图、审图页在忽略目录 `pet-assets/out/`
- UI/进程/协议/持久化表面：
  - 新增 `pet` 原生窗口角色与 `answra:pet:*` 频道；新增 `DesktopBridge.publishPetState / getPetSettings / setPetEnabled / onPetSettings / onPetState / requestPetState / sendPetAction / onPetAction / setPetPassthrough`
  - 新增持久化 `appData/Answra/pet/state.json`：只保存开关与窗口坐标，不保存状态、对话或工具内容
  - 新增托盘入口（桌宠首次启用后出现）与 `build/icon.png` 的 `extraResources` 打包声明
- 相关 Note：
  - [桌面形象与工作状态桌宠（提案）](../../proposed/feature/2026-12-14-desktop-pet-state-avatar.md)
  - [原生窗口生命周期与共享策略注册](../architecture/2026-10-14-window-surface-lifecycle.md)
  - [Electron 捕获保护兼容性](../bug-fix/2026-10-11-electron-capture-protection-compatibility.md)
  - [声明式浮窗系统 P0](../architecture/2026-11-11-declarative-surface-p0.md)

## 决定

### 1. 状态派生仍只有一份

`packages/ui/src/pet/petView.ts` 是唯一派生入口，输入是根组件已经持有的既有句柄：

- `ConnectionState`：非 `connected` 直接 `offline`。
- 聊天活动由 `ChatFeaturePanel` 用 `activityFromConversation` 投影成 `pending / thinking / working / replying / waiting / error` 后回调根组件；不新增全局 store，也不上提 `useGeneralChat`。
- 截图答题直接复用 `useScreenshotAnswer` 句柄；两个句柄同时存在时截图答题优先，没有进行中的截图流程才保留聊天侧错误。
- 面试语音取 `interview.voice.active || starting`。
- `derivePetState` 固定优先级：`offline > error > listening > working > thinking > replying > waiting > speaking > idle`；`done` 不是派生值，而由 `usePetPresentation` 在活动态退回 `idle` 时插入并停留 1.6 秒。
- 普通状态最短停留 350ms，`offline` / `error` 立即生效，避免“思考→读文件→思考”造成抽动。

主进程只校验 `PetState` 枚举、盖单调 `revision`、缓存最后一次状态并转发动作；pet 窗口按 revision 丢弃旧帧，不订阅 `SnapshotChanged` / `LiveFrame`，也不发 Agent 命令。

### 2. 独立窗口复用现有窗口配方

`petWindowController` 复用透明无边框窗口、`skipTaskbar`、`showInactive()`、`prepareWindowToShow()` 与 `clampWindowBoundsToWorkArea`：

- registry 角色策略为 `alwaysOnTopLevel: "floating"`、`nonActivating: "always"`；Windows 创建时 `focusable: false`。
- 捕获保护登记 `stealth-only` + `failClosed: true`；保护失败时隐藏而不是暴露。
- 位置独立持久化，默认主屏右下角，移动后 200ms 防抖写入；P0 只按主屏 work area 钳制，跨屏恢复留 P1。
- 窗口尺寸 `128 × 156`，角色 `96 × 96`，由 shared 常量与 CSS 舞台共同约束；气泡与角色都在同一个窗口内，避免原生裁切。尺寸经过三轮缩小：`320 × 360` → `160 × 190` → 当前值，依据是用户实机反馈「还是太大」；点击入口仍保留原有 token 尺寸，不随角色一起缩小。
- 状态道具承担动作语义：`working` 是伏在电脑前交替敲键盘，`replying` 是在笔记本上写字；`speaking` 才使用张嘴与对话泡，避免“回复”和“朗读”看起来一样。
- 显示需要两个握手都完成：`ready-to-show` 与 renderer 的 `PetChannels.Ready`。`Ready` 必须调用 `handlePetReady()`（置 `rendererReady` 再 `showWhenReady()`），只回发状态不会让窗口出现——这是 P0 首次实机验收时“开关已打开却看不到桌宠”的原因。
- 第一次状态发布之前窗口保持隐藏，避免露出空白透明窗；`setView` 与 `handleReady` 都会重新尝试显示，两个握手到达顺序不影响结果。

### 3. 形象用生成的位图帧，不用代码拼形状

提案写的是精灵图集，P0 第一版为了零素材依赖改用了内联原创 SVG 猫 + CSS 关键帧。实机审阅后这条路线被否决：用 `<ellipse>` / `<path>` 拼角色，无论怎么加环境光遮蔽和描边，小尺寸下都只是“几个圆拼起来的贴纸”，表现力上限在方法本身，不在参数。

最终做法是回到“形象是美术资产、代码只做播放器”：

- 素材由 `scripts/pet-assets/sensenova-pet.mjs` 调 SenseNova `sensenova-u1.6-lite` 生成，分两步：
  - `POST /v1/images/generations` 只出**一张角色基准图**（2048×2048）。
  - `POST /v1/images/edits` 出帧：第 0 帧以**角色基准图**为参考图（定姿态），之后的变体以**该状态自己的第 0 帧**为参考图（只改一处）。一次要求模型画十个姿态必然走形；拿基准图去改第二帧同样会走形——基准图是站姿，模型会照着它重画一个姿势而不是微调。
  - 请求固定 `watermark: false`、`prompt_extend: false`、`self_correction: false`。`prompt_extend` 是关键：默认开启会把写死的配色和比例扩写成别的描述，十张图会变成十只猫。
  - 原图背景指定纯品红 `#FF00FF`。不用白底是因为身体是米白，白底抠图会连胡须和描边一起啃掉；品红不在调色板里，键色安全。
- `scripts/pet-assets/process.mjs` 做落地处理：键色抠除（`k = min(r,b) - g`，品红 k≈255 而米白/墨色/灰绿都 k<0）→ 去溢色 → 按不透明包围盒裁切 → 分离式盒式重采样（预乘 alpha，避免透明边缘发黑）→ 统一 256×256 画框、**底部中心锚点**对齐 → 输出 RGBA PNG。
- 每状态的手工校正写在 `scripts/pet-assets/frames.config.json`：模型给的画面占比不可能天然一致，`scale` 补头身大小，`offsetX/offsetY` 补构图偏移。这是美术对齐，不是运行时逻辑。
- 渲染层 `PetStage` 只做 `state → 帧序列` 映射，帧图经 Vite `?url` 导入（`packages/ui/src/pet/frames/*.png`，构建后是有 hash 的独立资源，随 `vite build` 一起产出）。角色显示 96×96，帧图内自带 10px 留白。
- 每状态不是单张静图，而是 2~3 帧：眨眼、双爪交替敲键盘、握笔左右移动、嘴张合。帧序列与播放节奏（`durations`，单位毫秒）只有一份，在 `scripts/pet-assets/frame-specs.mjs`；`process.mjs` 用它生成 `packages/ui/src/pet/frames/index.ts`（含 `?url` 导入与 `PET_FRAMES` 表），渲染层只读这张表。
- 变体 prompt 一律写成「只做一处变化，其余完全不动」。整张重画式的变体会让帧间差异过大，播放时像抽搐；帧间差异越小越像动画。
- 播放器是 `PetStage` 里的 `setTimeout` 链，按**每帧自己的时长**推进：眨眼帧只显示 150ms，睁眼帧停 3.2s，而不是等时长轮播。全部帧叠在同一个盒子里切 `opacity`，不换 `src`，避免解码闪烁。`prefers-reduced-motion: reduce` 时停在第一帧。
- 缩放策略是「每帧各自装进画框 + 偏差闸门」，而不是全状态共用一个缩放比：逐帧 contain-fit 让每一帧的角色轮廓都填满画框，天然消除模型小幅放大缩小带来的漂移；闸门则挡掉轮廓比例真的变了的帧。
- 帧间几何闸门：`process.mjs` 逐帧算出「装进画框」的缩放比，与第 0 帧的偏差超过 6%（`FRAME_SCALE_TOLERANCE`）就**丢弃该帧**。模型经常把某个变体整体重画大一圈（实测 `working` 第 3 帧偏差 18%、`done` 第 2 帧 16%、`thinking` 第 2 帧两次都偏 13%），这种帧留在序列里会让角色周期性胀缩，比少一帧动画难看得多。实测结果：`idle`/`listening`/`error`/`offline` 各 2 帧，`working` 2 帧、`replying`/`speaking` 各 3 帧，`thinking`/`waiting`/`done` 退回单帧。
- 丢弃是显式的：`process.mjs` 会打印被丢的帧与偏差百分比，需要时按那条日志重出该帧，不是静默降级。
- 状态语义仍落在道具上：`working` 伏在电脑前、`replying` 在笔记本上写字、`speaking` 才用张嘴与对话泡，这样“执行工具”和“回复文本”在小尺寸下也能一眼区分。
- 设置页的 `PetStateGallery` 仍把同一套 `PetStage` 按 `PET_STATES` 铺成只读网格，现在直接呈现真实帧；它不参与状态派生、不发布 IPC，缩略图覆盖 `-webkit-app-region`，避免在设置面板里抢拖动。

### 4. 交互边界

- 角色本体用 `-webkit-app-region: drag` 拖动；状态气泡与右下角圆形按钮是 `no-drag` 的真实按钮，负责单击打开、双击截图、右键原生菜单。
- 透明窗口默认 `setIgnoreMouseEvents(true, { forward: true })`；渲染器用 `elementFromPoint` 判断指针是否落在 `[data-pet-hit]`，命中才关闭穿透。P0 是包围盒命中，alpha 掩码留 P1。
- 动作白名单固定为 `open / capture / settings / menu`；`menu` 由主进程直接 `Menu.popup`，其余动作转发回主窗口，复用现有 `openPanel` / `triggerScreenshot`，pet 窗口不直接调用 Agent 或写文件。
- 单击打开按当前模式选择对话或面试面板；设置动作直接打开设置页。

### 5. 截图排除与托盘

- 自有截图走 `desktopCapturer`，不能依赖 `stealth-only`（隐身关闭时不生效）。`runRegionCapture` 在创建框选 overlay 前显式 `hidePetWindowForCapture()`，`finally` 中恢复；与回复窗使用同一套前后置顺序。
- 托盘只在桌宠首次启用后创建，关闭桌宠后保留“显示桌宠”入口；未启用过桌宠的用户不会多出一个常驻托盘。菜单包含打开对话、设置、显示/隐藏桌宠、退出。
- 托盘图标开发态读 `app.getAppPath()/build/icon.png`，打包态读 `process.resourcesPath/icon.png`（两个 release Profile 的 `extraResourcesAppend` 都带该文件），并缩放到 16px；读取失败时跳过托盘并记录日志，不创建不可见入口。

## 影响表面

- 用户可见：设置页新增“桌面形象”分组，默认关闭；开启后桌面出现原创猫形象与状态气泡，状态来自聊天、截图答题和面试语音。托盘在首次启用后出现。
- 窗口与层级：新增 `pet` 角色，只复用 registry 的置顶/非激活/捕获保护策略，不改变主窗口、回复窗和声明式浮窗的既有策略。
- 隐私：IPC 只传状态枚举与 revision，不传自由文本；气泡文案是本地静态映射；隐身时走捕获保护，自有截图显式隐藏。
- 性能：新增一个常驻透明 renderer；一个 `setTimeout` 链按当前状态的帧时长推进，只把当前状态的 2~3 张帧挂在 DOM 上（切帧只切 `opacity`，不重新下载、不解码）；`prefers-reduced-motion: reduce` 时停在第一帧且不排定时器；状态切换不驱动 React 逐帧渲染，也不在窗口不可见时暂停（P1 待补）。
- 退出路径：托盘存在时仍以主窗口为唯一主体，主窗口关闭按现有规则退出；托盘不是后台常驻进程入口。

## 曾考虑的替代方案

- **精灵图集作为 P0：** 首版担心素材、授权与帧图管线成本，先用 SVG 验证状态价值；实机审阅否决后回到本路线，用生成模型出静态帧，逐帧动画仍留给 `PetPack`。
- **Live2D / VRM：** 角色只显示 128×128，Cubism runtime 与可商用模型要 1~2MB，缩放后的收益不抵成本。
- **pet 窗口自行订阅 snapshot / live frames：** 会引入第二套 transcript 折叠，而且 pet 不知道当前模式与活动会话；现在由主窗口派生后发布，main 只做校验与 revision。
- **把桌宠并入主悬浮条窗口：** 省一个窗口，但透明穿透、拖动、固定尺寸和焦点策略会和悬浮条布局互相污染；独立 `pet` 窗口只复用窗口配方。
- **用系统通知或托盘图标表达状态：** 通知只能表达离散事件并可能泄露内容，托盘图标无法表达持续动作；托盘只作为控制入口。
- **未启用也常驻托盘：** 会改变所有用户的退出/恢复心智，并违反“悬浮条是唯一入口、不保留后台托盘”的既有契约；改为首次启用后才创建，关闭后保留本次会话的恢复入口。

## 后果与防回退

- 不要把状态派生挪进 main 或 pet 窗口：main 只盖 revision，pet 只渲染；新增状态必须先改 `PET_STATES` 与 `derivePetState` 的优先级测试。
- IPC 不得新增自由文本字段；气泡只允许本地静态文案，避免把 prompt、路径、工具输出带进透明窗口。
- 截图流程必须保留显式隐藏/恢复 pet 的调用；只依赖隐身捕获保护会在这条路径上留下隐私缺口。
- 托盘不能变成后台退出入口：主窗口关闭仍按现有规则退出；托盘只在桌宠启用后出现。
- `build/icon.png` 必须留在两个 Profile 的 `extraResourcesAppend` 中；删除或移动它会让托盘静默消失。
- 形象不允许再退回“用几何图元拼角色”的做法：小尺寸下读不出体积，已实测被否决。要改形象就改生成素材，不要改 `PetStage` 去画形状。
- 重出形象必须走同一条链：先 `master` 再 `pose <state>`，并且保持 `prompt_extend: false`。跳过基准图直接文生图会让十个状态变成十只不同的猫。
- 每状态的缩放/偏移只能改 `scripts/pet-assets/frames.config.json`，不要在 CSS 里给单个状态写 `transform: scale()` 补丁，否则动画会和校正互相覆盖。
- `frames/index.ts` 与 `frames/*.png` 是 `process.mjs` 的生成物，不要手改；手改会在下一次出图时被整目录清掉。要加帧就改 `frame-specs.mjs` 再重跑出图。
- 新增帧时先确认它是「一处变化」：帧间差异越大，播放时越像抽搐，而不是越丰富。
- 生成原图与审图页留在忽略目录 `pet-assets/out/`：入库的只有脚本、prompt 和最终帧图，不要把几 MB 的中间产物提交进来。
- 若实机确认 `-webkit-app-region: drag` 在 `focusable: false` 窗口上不可靠，退回提案中的 pointerdown + `screen.getCursorScreenPoint()` 轮询方案，而不是给窗口恢复焦点。

## 验证

- 自动化：
  - `packages/ui/test/petView.test.ts`：活动投影、截图/聊天优先级、状态优先级、最短停留与 `done` 保持。
  - `packages/ui/test/PetWindowApp.test.tsx`：revision 丢弃旧帧、动作白名单、穿透命中切换。
  - `packages/ui/test/PetStateGallery.test.tsx`：设置页预览覆盖全部 `PET_STATES` 与本地文案。
  - `packages/ui/test/PetStage.test.tsx`：每个状态都有等长的帧与时长、按各自时长推进并回绕、`prefers-reduced-motion` 时停在第一帧。
  - `packages/ui/test/FloatingBarApp.pet.test.tsx`：启用后发布、托盘/桌宠动作复用现有入口、设置开关镜像。
  - `apps/desktop/test/petIpc.test.ts`：主窗口/pet 窗口来源校验、状态与动作白名单、开关 IPC，以及 `Ready` 必须走就绪握手。
  - `apps/desktop/test/petWindowController.test.ts`：`ready-to-show` + renderer 就绪两个握手、首个状态到达前保持隐藏、截图隐藏/恢复。
  - `apps/desktop/test/petStateStore.test.ts`：默认关闭、损坏文件回落、开关与坐标持久化、非法坐标拒绝。
  - 已运行 `pnpm lint`、`pnpm tokens:check`、`pnpm architecture:check`、`pnpm notes:check`、`pnpm roadmap:check`，以及 shared/ui/desktop typecheck。
  - 形象管线：`vite build --mode answer` 通过，10 张帧以带 hash 的独立资源产出；`node scripts/pet-assets/process.mjs` 的十帧在 256×256 棋盘格上逐个目视验收（含 128 / 112 / 56px 实际尺寸），确认无品红残留、无黑边、头身比例跨状态一致。
- 待实机验证（Windows 11，本次实现环境无法完成）：
  - 非激活窗口在隐身开启/关闭两种状态下的点击、穿透与 `-webkit-app-region` 拖动。
  - 多显示器/不同 DPI 的位置恢复。
  - Teams/腾讯会议共享屏幕与 Windows 截图工具下 pet 的可见性。
  - 托盘图标在打包产物中的显示与菜单行为。
