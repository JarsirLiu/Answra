# Note：对话图片在入口归一化（normalize）

状态：已实施

## 问题

对话里的图片从选择文件到进入模型，全程是**原始 base64，没有任何压缩或重编码**：

1. **renderer 只做编码**：`packages/ui/src/app/attachments.ts:30-40` 用 `FileReader.readAsDataURL()` 把文件原字节转成 data URL，不缩放、不改质量。
2. **截图同样原样**：`apps/desktop/src/main/capture/captureService.ts:84-92` 的 `cropToDataUrl` 直接 `toDataURL()`，输出原尺寸 PNG。
3. **入口只校验不处理**：`apps/desktop/src/main/agent/conversationImages.ts:5-30` 限制单张 dataUrl ≤ 11.2MB 字符串、单条 ≤ 8 张；`apps/agent/src/core/model/imageInput.ts:2` 再限制解码后 ≤ 8MB。
4. **落库原样**：`apps/agent/src/core/transcript/sessionItemDrafts.ts:36-41` 把 `message.images` 整个写进 `session_items.payload_json`。
5. **每轮重发**：`apps/agent/src/core/transcript/projection.ts:79-93` 每次模型请求都把 dataUrl 解码成 image part 重新发送。

后果是可量化的：一张 4MB 的 PNG 截图，dataUrl 约 5.4MB；单条 8 张图接近 43MB。这些字节会同时进入 SQLite、会话快照、桌面 IPC、远程帧，并且每一轮模型请求都重发一次。CLI 虽然完全不显示图片（`apps/cli/src/tui/transcript/MessageRow.tsx:25-35` 只渲染文本），也照样把这些字节加载进内存。

对照两个参考实现：

- opencode 在图片进入时归一化到最长边 2000、base64 上限 5MB，超限按 PNG → JPEG 80/70/55/40 逐档降（`packages/core/src/image/image.ts` 的 `Limits` 默认值）。
- codex 落盘保留原图，但每次发请求前 resize 到 high 2048 / original 6000 并重编码（`codex-rs/utils/image/src/lib.rs:26,86-93`）。

Answra 两边都没有做。本提案只解决这一件事；不做外置存储，也不改线上协议形状。

## 涉及范围

- 代码/模块：
  - 新增 `apps/agent/src/core/image/`：`limits`、`probe`（宽高/动图/透明）、`photon`（wasm 加载）、`transform`（解码/缩放/方向/编码）、`exif`（orientation）。与 read 图片分支共用，避免 `core/model` 反向依赖工具目录。
  - 新增 `apps/agent/src/core/model/imageNormalize.ts`（透传判定、缩放、编码、质量阶梯、方向处理）。
  - 调整 `apps/agent/src/core/model/requestContent.ts`：在 `validateModelRequest` 之前提供归一化入口。
  - 四个入口调用点：`apps/agent/src/conversation/application.ts:294`、`apps/agent/src/coding/application.ts:179`、`apps/agent/src/answer/application.ts:101`、`apps/agent/src/interview/application.ts:233`。
- UI/进程/协议/持久化表面：
  - 持久化：`session_items.payload_json` 中 `images[].dataUrl` 的**内容体积**变化，schema 不变。
  - 协议：`AgentCommand`、`AgentFrame`、IPC 频道、remote frame 均不变。
  - UI：仍然用 `<img src={dataUrl}>` 渲染，只是字节变小。
- 相关 Note：
  - [read 工具支持图片读取与区域裁剪](2026-12-07-read-image-and-region.md)

## 决定

### 1. 位置：入口归一化，落库前完成

在四个应用入口的消息校验处把 `validateModelRequest(request)` 换成 `prepareModelRequest(request)`：

1. 逐张解码 data URL；
2. 超过阈值的图片按规则缩小、重编码；
3. 结果写回 `request.images`；
4. 再走现有的 `validateModelRequest`，作为最后一道闸。

归一化必须发生在**创建 user 消息、写 `session_items` 之前**，这样落库、快照、模型请求拿到的是同一份压缩后的字节。落库时再压缩等于每轮都要从原始字节重算，没有收益。

### 2. 规则

- **透传条件**：最长边 ≤ 2000 且解码字节 ≤ 3.75MB（约 5MB base64）。满足就原样放行，不重编码。
- **超限处理**：
  - 先按比例缩到最长边 2000；
  - 依次尝试 PNG、JPEG 80、70、55、40；
  - 单档仍超字节预算时按 0.75 继续缩，直到落进预算；
  - 全部失败才拒绝，文案说明是体积问题，不静默丢弃。
- **PNG 优先**：有透明通道、源图本就是 PNG、或像素面积较小的图优先 PNG，避免截图与文字被 JPEG 糊掉。
- **动图不重编码**：GIF 与 animated WebP 一律透传；超过字节预算时直接拒绝，不静默压成静态首帧。
- **EXIF 方向**：解码后按 orientation tag 旋转；photon 不做这一步，必须显式处理，否则手机截图会躺倒。
- **硬拒绝线**：单张解码字节 > 20MB 直接拒绝（当前是 8MB，等于把「缩一缩还能用」的图也挡在门外）。

### 3. 编解码后端

复用 read 图片分支的 photon 模块与打包 spike，不额外引入依赖。

wasm 不可用时**降级为「超限拒绝 + 明确文案」**，不允许静默放行原始大图——那会退化成今天的现状，还多一层误以为已经处理过的错觉。

第一版同步执行。若实测发现大图阻塞 agent 事件循环（面试场景会连带 VAD/ASR 抖动），再把解码挪到 `worker_threads`，接口预留成异步。

### 4. 明确不做

- 不做 blob 外置存储与 `media:<hash>` 引用；那是独立决策，另开 Note。
- 不做 renderer 侧预压缩作为主路径（见替代方案）。
- 不改 `AgentCommand` / `AgentFrame` / IPC / remote frame。
- 不改单条 8 张上限。
- 不迁移历史数据：只对新消息生效。

## 影响表面

- **模型**：收到的图片像素变小，细节可能略降；文字截图优先 PNG，避免模糊。
- **桌面**：缩略图仍是 dataUrl，加载更快；`session_items` 行显著变小。
- **CLI**：仍然不显示图片，但会话加载时需要搬运的字节变少。
- **远程**：`SessionFrame` 形状不变，单帧体积变小。
- **持久化**：schema 不变，`payload_json` 变小；旧会话保持原样。
- **面试 intake**：截图与粘贴图片同样受约束，行为与对话一致。
- **上下文估算**：`core/context/tokenEstimate.ts` 按图片字节估算，归一化后估算更贴近实际。

## 曾考虑的替代方案

- **renderer 侧 canvas 预压缩作为主路径：** 舍弃。Chromium 解码更快、能吃掉部分 CPU，但 CLI、远程 host、未来的移动端都绕不过 agent；agent 仍要兜底，等于两套规则。canvas 可以做后续的额外优化，但不是唯一实现。
- **落库时压缩、发送时用原图：** 舍弃。方向反了：每轮请求才是重复成本最大的地方，库里小、请求里大等于把代价放到最贵的位置。
- **只压不缩（保持原分辨率，只降 JPEG 质量）：** 舍弃。4K 截图在 2000px 上限下本来就会被 provider 侧缩小，先降质量只会让模型看到更差的图。
- **一律无脑重编码：** 舍弃。已经达标的图片会被无谓地再压一次，文字截图受损最明显。
- **超限直接拒绝（维持现状加严）：** 舍弃。让用户自己去找工具压缩，是把工程债转嫁给使用者。
- **改用 sharp：** 舍弃。单平台约 20MB 原生二进制，桌面与 CLI 分发都要处理平台矩阵和 asar unpack；photon 的 1.79MB wasm 已够用。
- **外置 blob 存储（同类路径）：** 暂不采用。它解决磁盘与行大小，不解决线协议体积，还要 migration、引用计数和回填；应先拿到归一化这个数量级的收益，再按实测决定是否值得。

## 后果与防回退

- 收益：`session_items.payload_json`、会话快照、IPC 与每轮请求里的图片体积都按最长边 2000 收敛；模型仍能读到清晰内容。
- 成本：归一化要多一次解码/重编码（同步 CPU）；动图不重编码，超预算直接拒绝而不是丢帧。
- 防回退约束：
  - 归一化必须在创建用户消息、写 `session_items` 之前完成，保证落库、快照与请求拿到同一份字节；
  - 解码/缩放/编码只能走 `core/image/render.ts` 与 `transform.ts`，禁止各入口各写一套；
  - 上限常量只在 `core/image/limits.ts` 维护，调整必须同步本 Note 与 read 图片 Note。

## 实现进度

2026-12-07 已落地：`core/image/{limits,probe,photon,transform,exif}.ts`、`core/model/imageNormalize.ts`、`prepareModelRequest`，
四个入口（conversation / coding / answer / interview）已切换到 `prepareModelRequest`，answer 的归一化在 `active.set("claiming")` 之后执行。

- 已有自动化证据：`test/core/image/*` 与 `test/core/model/imageNormalize.test.ts` 覆盖透传、超边缩放重编码、像素炸弹、动图拒绝、方向解析；coding 入口有一条端到端用例，验证 2500px 图落库后宽度为 2000；agent 全量 139 文件 / 1119 用例、CLI 81 文件 / 569 用例通过。
- 打包：photon 进入桌面 `agent-worker` 与 CLI `dist/main.mjs`，wasm 由构建脚本复制到同目录并已用探针解码验证（详见[read 图片读取 Note](2026-12-07-read-image-and-region.md) §6）。
- 待补：桌面与 CLI 安装包内 asar 的 wasm 加载、4K 截图文字清晰度与数据库体积对比；未迁移历史会话。

## 验证

- 自动化：`test/core/image/*` 与 `test/core/model/imageNormalize.test.ts` 覆盖透传、超边缩放重编码、像素炸弹、动图拒绝、方向解析；coding 入口有端到端用例验证 2500px 图落库后宽度为 2000；agent 全量 145 文件 / 1157 用例通过，`pnpm verify` 退出码 0。
- 构建：CLI 与桌面的 esbuild 产物都在 bundle 同目录放置了 `photon_rs_bg.wasm`。
- 待补：安装包内 asar 加载、4K 截图文字可读性、数据库体积对比，见 §验收标准。

## 验收标准

- 可观察结果：
  - 贴一张 4MB 的 PNG 后，该会话 `payload_json` 明显变小，模型仍能正确描述图片内容；
  - 贴一张含小字的 4K 截图，模型仍能读清文字（验证 PNG 优先）；
  - 贴 GIF 动图不会被压成静态图；
  - 打开历史会话的快照体积下降，加载更快。
- 自动化验证：
  - `imageNormalize` 单测覆盖：达标透传、超最长边、超字节预算、透明 PNG、GIF 拒绝、EXIF 旋转、坏 data URL、全部降档后仍超限；
  - 四个入口（conversation / coding / answer / interview）各有一个归一化生效的用例；
  - `pnpm verify` 全绿。
- 需要的实机验证：
  - 桌面粘贴 4K 截图与简历截图，观察模型识别质量与数据库体积；
  - 面试 intake 粘贴截图；
  - 打包后的 agent-worker 与 CLI bundle 都能加载 photon wasm；缺失时拒绝文案正确。

## 风险

- **wasm 打包失败：** 降级为拒绝会让功能退化成「大图不能用」。必须用打包后 smoke 验证，不能只在源码测试里通过。
- **同步解码阻塞事件循环：** 20MB 上限的单张图解码可能到秒级；面试场景会连带影响 VAD/ASR。第一版接受，实测超阈值再挪 worker。
- **JPEG 损伤文字：** 靠「PNG 优先 + 只有超限才降档」控制；仍可能出现边缘模糊，验收里要专门看文字截图。
- **EXIF 处理错误：** 方向错会让模型看到躺倒的图；必须用带 orientation 的样本做单测。
- **改变模型可见像素：** 这是行为变化，不只是性能优化。压缩参数一旦调整，模型看到的内容也会变，需要有 Note 记录并重新验收。
- **历史数据不迁移：** 旧会话仍带着原始大图，数据库不会立刻变小；这是有意的，迁移量大且收益递减。
