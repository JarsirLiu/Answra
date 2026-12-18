---
id: RM-0008
title: "桌面操控执行底座（批次与观察契约）"
status: in-progress
parent: null
depends: []
milestone:
ref: docs/notes/proposed/architecture/2026-12-17-reusable-computer-use-foundation.md
updated: 2026-12-18
shipped: []
external: null
---

## 目标

把桌面操控的执行、观察与时序做成与入口无关的底座：在共享契约、`computerService`、Agent 工具层与 Windows 平台适配层落地纯屏幕坐标输入、有序动作序列、观察标识/帧指纹、步骤时序、平台加固与生产接线，为后续审批模块与实时模式复用同一执行路径。

## 进展

- [x] shared schema 增加 `sequence` 动作序列、观察 `observationId` / `frameFingerprint`、步骤时序与失败进度字段
- [x] `computerService` 实现批次单队列槽位串行、显示器解析与取消检查、失败即停、一次最终稳定观察
- [x] Agent `ComputerAct` 接受 `sequence` 并格式化步骤时序与失败进度，不泄露键入文本
- [x] 单元测试覆盖契约边界、队列隔离、步骤失败/取消、通用屏幕坐标注入、旧目标字段拒绝与序列前台变化继续
- [x] 观察策略与键鼠滚轮/文本输入规划纯函数抽离（`observationPolicy`、Windows 纯规划函数）；窗口身份模块随窗口枚举能力一并移除（2026-12-18）
- [x] Windows 平台层加固：滚轮单位与 HWHEEL 修复、文本逐字符节流与取消、输入跟踪/释放
- [x] 按产品决定暂不做审批运行时/UI，Windows 完整 Profile 组合根已将 `ComputerService` 注入 `AgentService`
- [x] 通用屏幕放缩：`scroll.modifiers` 支持 Ctrl+滚轮等修饰键滚轮，`observe.region` 支持归一化区域裁剪只读观察
- [x] 通用屏幕坐标输入：移除 `targetWindowId` / `expectedObservationId` / `focus` / 自动激活 / 观察 TTL / 键盘窗口守卫；动作只绑定 `displayId` 与屏幕坐标，`type`/`key` 直接发给当前系统键盘焦点
- [x] 观察与截图收敛：`ComputerObserve` 只读整屏观察、同批桌面截图只保留最新帧、清楚说明 `stable:false` 与直接操作可见屏幕/优先 `sequence` 引导
- [x] 完整屏幕帧跨 Step 保留：本 Turn 最新完整桌面截图在每个后续模型请求中附带；`observe(region)` 只作为额外放大图，不替换完整帧；下一 Turn 首步或会话释放清理
- [x] 观察 DTO 移除窗口枚举与窗口身份字段（2026-12-18）：包括旧的最小化窗口列表实现；ComputerUse 只依据完整屏幕图像操作
- [x] 纯屏幕观察收口（2026-12-18）：移除模型观察 DTO、Agent 工具和 Windows 平台中的窗口枚举/前台查询/窗口身份；ComputerApp 仅启动进程并观察主显示器；ComputerAct 与 ComputerGuide 使用最新整屏截图像素，模型格式输出物理屏幕映射比例，详见 [ComputerUse 纯屏幕操作与坐标一致性](../../notes/implemented/simplification/2026-12-18-computer-use-screen-only-contract.md)
- [x] 完整屏幕截图保留捕获原始尺寸（2026-12-18）：移除 1280px 降采样与 2000px schema 限制，坐标与截图边长上限统一为 10000；超出截图字节预算时明确失败，不静默缩放
- [ ] Windows 11 实机验收：短任务批次延迟、成功/失败即停、取消释放、真实 UWP 与多显示器/DPI 表现、任务栏/托盘/桌面点击与键盘焦点、截图包含 Answra 可见界面、Ctrl+滚轮缩放与区域观察
- [ ] 后续独立模块：通用工具审批门禁与审批 UI（不阻塞当前生产启用）

## 下一步

做 Windows 11 实机验收并记录证据；之后再按需要独立评估通用工具审批模块和实时屏幕模式，不把审批状态或实时语义塞进 `computerService`。

## 验收

- 自动化：shared / agent / desktop 的 computer 测试与 typecheck 通过（shared 6 项、agent 16 项、desktop 60 项）。
- 实机：Windows 11 短链任务返回完成截图与每步时序；完整屏幕截图使用显示器原始像素尺寸，坐标与物理屏幕位置一对一，包含 Answra 可见界面；键盘输入进入系统当前焦点；跨会话 FIFO 不交错；取消/失败后无后续输入与残留按键/鼠标按钮；浏览器/图片/PDF 查看器中 `scroll.modifiers=["ctrl"]` 可缩放且不残留修饰键，`observe.region` 裁剪与完整帧坐标符合整屏语义。
- 安全：显示器/坐标边界、输入白名单与上限、取消/失败/退出释放保持生效；输入不按窗口身份/前台拦截（真实用户语义）；无审批门槛已是明确的当前产品决定，后续审批作为独立模块接入。

## 风险 / 阻塞

Windows 11 实机验收尚未执行；审批运行时/UI 暂缓，当前生产工具无逐动作确认，安全性依赖硬安全边界与模型对高风险动作的确认引导；纯屏幕输入不提供目标窗口校验，键盘输入按系统当前焦点生效；逐字符文本输入会拉长中长文本耗时，需实机校准。
