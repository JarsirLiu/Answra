# Note：桌面操控通用滚轮缩放与观察区域放大

状态：已实施

## 问题

桌面操控已经支持滚轮、键盘和截图，但对“通用屏幕放缩”存在两处缺口：

1. **`Ctrl + 滚轮` 缩放无法表达**：浏览器、图片查看器、PDF/Office 查看器等大量应用把 `Ctrl + 滚轮` 作为通用页面缩放；此前 `scroll` 只能发送纯滚轮事件，`key` 又只能整组按下并释放，不能按住修饰键再滚轮。用户要缩放页面只能先猜测应用快捷键（如 `Ctrl +` / `Ctrl -`），或手动点击缩放按钮。
2. **细节看不清时没有观察层放大**：每次观察返回整屏截图，且长边上限 1280；大屏上的 PDF 小字、图片细节在小截图里难以辨认。现有捕获没有区域裁剪，模型也不能只截取局部。

缩放页面/图片/应用界面属于通用屏幕输入与观察能力，不应按应用写专属命令。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：新增 `COMPUTER_SCROLL_MODIFIERS`、`ComputerModifier`、`computerObservationRegionSchema`；`scroll` 与序列内 `scroll` 步骤增加可选 `modifiers`；`observe` 与观察结果增加可选 `region`
  - `apps/agent/src/computer/tools/act.ts`、`observe.ts`、`descriptions.ts`、`format.ts`：工具 JSON schema、模型可见说明、动作摘要与观察格式化
  - `apps/desktop/src/main/computer/ports/computerPlatformAdapter.ts`：`PlatformScrollOptions.modifiers` 与 `PlatformCaptureOptions.region`
  - `apps/desktop/src/main/computer/geometry.ts`：`normalizedRegionToDisplayPixels` 纯函数
  - `apps/desktop/src/main/computer/platform/windows/keyMap.ts`、`inputInjection.ts`：`buildModifierHoldEvents` 与按住修饰键→滚轮→释放的注入序列
  - `apps/desktop/src/main/computer/platform/windows/screenCapture.ts`：`clampCaptureRegion` 与捕获后裁剪
  - `apps/desktop/src/main/computer/computerService.ts`：观察区域映射/透传与结果 `region`；滚轮 `modifiers` 透传
  - 测试：`packages/shared/test/computerSchema.test.ts`、`apps/agent/test/computer/computerTools.test.ts`、`apps/desktop/test/computer/*.test.ts`
- UI/进程/协议/持久化表面：
  - 不新增工具、UI、审批状态、worker 帧、IPC 或持久化字段
  - 工具入口仍只有 `computer.observe` / `computer.act` / `computer.app`
  - 动作坐标语义不变：始终相对整块显示器的 0~1000 归一化坐标；`region` 只影响观察截图
- 相关 Note：
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)
  - [桌面操控动作序列与观察绑定契约](2026-12-17-computer-use-sequence-and-observation-contract.md)
  - [桌面操控 Windows 平台层加固与生产接线](2026-12-17-computer-use-windows-hardening-and-production-wiring.md)
  - [对话作为超级入口与桌面操控](../../proposed/feature/2026-12-17-conversation-super-entry-desktop-control.md)

## 决定

- **用通用修饰键+滚轮表达页面缩放，不新增 zoom 命令**：`scroll` 增加可选 `modifiers`，白名单固定为 `ctrl`、`alt`、`shift`、`win`，非空、不重复、最多 4 个；滚轮单位（120 一格）与方向约定保持不变。这样 `modifiers: ["ctrl"]` 即为通用 `Ctrl+滚轮`，覆盖浏览器、图片/PDF 查看器、Office 等页面缩放；`["shift"]` 可做横向滚轮，`["ctrl","alt"]` 等组合也可表达。
- **平台层在同一批事件中按住、滚动、释放**：Windows `buildModifierHoldEvents` 按固定顺序（ctrl→alt→shift→win）生成按下事件、逆序生成释放事件并去重；`inputInjection.scroll` 先校验滚轮增量与修饰键，再按“移动指针（可选）→修饰键按下→滚轮→修饰键释放”写入同一次 `SendInput`。部分发送/异常时沿用已有 `heldKeys` 跟踪与释放路径，不留下按住的修饰键。
- **观察层增加只读区域裁剪**：`computer.observe` 支持可选 `region`（相对显示器 bounds 的归一化矩形，`x+width<=1000`、`y+height<=1000`）；service 用 `normalizedRegionToDisplayPixels` 换算成相对显示器左上角的物理像素矩形，Windows 捕获在 JPEG 缩放前裁剪 `NativeImage`；观察结果带回 `region`，模型文本明确写出 `screenshotRegion`。裁剪保留原始像素密度（整屏被压到 1280 时局部仍按原始分辨率返回），不改变用户桌面。
- **动作坐标继续相对整块显示器**：区域截图只改变返回画面范围，`move/click/scroll/type/key/sequence` 的 `x/y` 仍按 `display.bounds` 归一化；格式化文本明确提示要基于整屏坐标或重新调用不带 `region` 的观察，避免把裁剪图上的位置直接当整屏坐标导致误点。
- **仅 `observe` 支持 `region`**：动作与序列的完成截图仍返回整屏，保持目标绑定、稳定等待和批次结果格式不变；区域观察用于读取细节的额外只读调用。
- 明确不做：独立 `zoom` 命令或应用专属适配、触摸板双指捏合、拖拽/平移、按住修饰键跨多次工具调用的持久状态、Windows 放大镜专用控制原语。系统级放大仍可通过既有 `computer.app`（`magnify.exe`）与 `key`（`Win`+缩放键）间接完成。

## 模块边界

- `packages/shared/src/schema/computer.ts`：只定义跨进程 DTO、修饰键白名单与区域范围校验；不包含 Win32 标志、Electron 裁剪或工具文案。
- `apps/agent/src/computer/`：只更新参数校验、模型可见 schema/描述与结果文本；不感知平台键位映射或图像裁剪；不把应用名写进命令语义。
- `apps/desktop/src/main/computer/ports/`：只扩展 OS 原语参数（修饰键与物理裁剪矩形），不暴露原生句柄或 Electron 类型。
- `platform/windows/`：修饰键按住/释放与 `SendInput` 顺序、NativeImage 裁剪及范围钳制留在 Windows 适配层；`keyMap` 的修饰键事件保持纯函数可测。
- `computerService.ts`：只做归一化区域到物理像素的几何换算、命令透传与观察 DTO 组装；不 import Electron/Win32。

## 曾考虑的替代方案

- **为图片/PDF/浏览器分别加 `zoom` 命令或应用适配**：直接但重复、脆弱，遇到新应用就要再加；舍弃，用通用 `Ctrl+滚轮` 与快捷键表达。
- **在 `sequence` 里拆成 `key down ctrl` → `scroll` → `key up ctrl`**：现有 `key` 只能整组按下并释放，没有跨步按住状态；新增持久按住语义会扩大取消/释放/焦点变化面；舍弃，在单次 `scroll` 内原子地按住并释放修饰键。
- **裁剪观察后把动作坐标改为相对裁剪图**：模型看图更直观，但会改变所有动作的坐标基准，绑定/过期/序列和文档全部要改，且容易在切换观察后误点；舍弃，保持动作坐标相对整块显示器并明确提示。
- **观察时把局部裁剪图放大到最大边**：可以变大，但不会增加真实信息，还会增加上下文与字节；舍弃，先保留原始像素密度，后续有实测证据再调策略。
- **把 Windows 放大镜控制做成专用原语**：依赖 DWM 合成层的截屏/坐标表现尚未实测；舍弃，本次只做通用输入与观察，放大镜仍可通过既有应用启动与快捷键尝试。

## 后果与防回退

- 模型现在用一条 `scroll` 命令即可完成通用 `Ctrl+滚轮` 缩放（`modifiers: ["ctrl"]`），也能放入 `sequence` 与其他固定步骤组合；不会再为每个应用增加专属缩放命令。
- 修饰键只在单次滚轮调用内按下并释放，不支持跨调用“按住 Ctrl 再多次动作”；需要连续缩放时重复 `scroll` 或使用 `sequence`（最多 8 步）。
- `modifiers` 出现空数组、重复值或白名单外键名会在 schema 层被拒绝；平台层构造事件失败时不会发送任何按键，不会遗留按住状态。
- `observe(region)` 的截图尺寸可能小于整屏截图；模型文本已注明坐标仍相对整屏。未来若修改坐标语义或裁剪策略，必须同步工具描述、共享 schema 与格式化测试。
- 区域裁剪只解决细节读取，不改变实际页面缩放；实际缩放仍需 `modifiers: ["ctrl"]` 滚轮或应用快捷键。触摸板捏合、拖拽与系统放大镜控制仍未实现。
- 真实 Windows 11 上 `SendInput` 的 `Ctrl+滚轮` 在浏览器/PDF/图片查看器等目标应用的行为、修饰键不残留、裁剪尺寸/DPI 表现尚未实机验收，仍跟踪在 RM-0008。

## 验证

- `pnpm --filter @answra/shared exec vitest run test/computerSchema.test.ts`：6 通过（含 scroll modifiers 合法/重复/非法、observe region 边界与结果 region 校验）。
- `pnpm --filter @answra/agent exec vitest run test/computer`：15 通过（含 observe region 与 scroll modifiers 命令映射、动作摘要、screenshotRegion 提示与非法输入拒绝）。
- `pnpm --filter @answra/desktop exec vitest run test/computer`：58 通过（含修饰键按住/逆序释放、区域到物理像素映射、裁剪钳制、service 透传与观察结果 region）。
- `pnpm --filter @answra/shared typecheck`、`@answra/agent`、`@answra/desktop` typecheck 通过；`pnpm notes:check`、`pnpm roadmap:check`、`pnpm verify` 见最终门禁记录。
- 尚未在 Windows 11 实机验证真实应用中的 `Ctrl+滚轮` 缩放效果、修饰键残留与区域裁剪截图；留待 RM-0008 实机验收。
