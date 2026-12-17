# Note：桌面操控目标窗口观察、自身截图排除与重复截图收敛

状态：已实施

> 后续：2026-12-17 通用屏幕坐标输入改造已移除 `targetWindowId` / `expectedObservationId` 观察绑定与目标激活，`observe` 恢复为只读整屏观察；自身窗口捕获保护 60ms 等待、同批桌面截图只保留最新帧、`stable:false` 文案与直接操作已有窗口引导仍保留。当前契约见 [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)。下文目标观察相关内容为历史记录。

## 问题

[桌面操控改为显式目标窗口绑定与自动激活](2026-12-17-computer-use-target-window-activation.md) 已让动作可以指定 `targetWindowId` 并自动激活，但真实会话（2026-12-17 16:51 `active-chat-conversation`）仍暴露出四类体验问题：

1. **观察截图仍可能是 Answra 自身面板**：`ComputerObserve` 只能看当前前台整屏。模型 `focus` 已有 Edge 窗口后，下一次 `observe` 时前台又回到 Answra，结果 `activeWindow: none`、截图是 Answra 面板，无法用于定位 Edge 标签页。同时 `screenCapture` 临时打开自身窗口捕获保护后立即调用 `desktopCapturer`，没有给 DWM 合成留生效时间，存在截图仍包含自身窗口的竞态。
2. **反复截图/重复观察**：`focus` 的完成观察常因整屏动画返回 `stable: false`，格式化文案称“可能是过渡帧”，模型因此频繁再调 `ComputerObserve`；同一模型响应里还会并行发两次 `ComputerObserve`（不同 region 或重复观察），所有截图都进入 `pendingImages`。整轮任务 20 次工具调用产生 20 张截图，其中多次是 Answra 面板或重复画面。
3. **模型不会优先直接操作已打开窗口**：虽然工具说明已有避免 `Ctrl+Shift+A` 的提示，模型仍两次触发被飞书拦截的全局快捷键，并打开 Edge 标签页操作菜单/搜索，而不是在已有 Edge 窗口截图里直接点击目标标签页；描述也缺少“不要点任务栏、不要重新启动浏览器、直接点击已打开标签页”的明确约束。
4. **批量动作能力存在但引导不够突出**：`sequence` 已支持同一目标窗口最多 8 步串行动作，也允许多个工具调用在同一响应中串行执行，但描述没有把“2 步以上可预测动作优先用 `sequence`”放到足够明确的位置，模型仍倾向逐动作单调用。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/computer.ts`：`observe` 命令新增可选 `targetWindowId` 与 `expectedObservationId`
  - `apps/agent/src/computer/tools/observe.ts`、`descriptions.ts`、`format.ts`：观察工具支持目标窗口参数与动作摘要；工具说明补充目标观察、整屏观察、禁止任务栏/重启浏览器/飞书冲突快捷键、少重复观察、优先 `sequence`；`stable: false` 文案改为“返回的仍是最新完整帧，不要仅因 stable=false 重新观察”
  - `apps/desktop/src/main/computer/computerService.ts`：`observe(targetWindowId)` 复用目标解析/身份校验/自动激活，按目标显示器截取整屏，返回目标为 `activeWindow`；`listWindows` 仍可用
  - `apps/desktop/src/main/computer/platform/windows/screenCapture.ts`：临时开启自身窗口捕获保护后等待一个很短的有界 DWM 生效时间（60ms，可取消）再捕获，并在原 `finally` 中恢复
  - `apps/agent/src/core/attachment/pendingImages.ts`：同一会话请求里新的 `computer` 截图覆盖较早的 `computer` 截图（保留 read/browser 图片与 4 张总上限），避免一次响应附加多张过期桌面帧；后续完整帧跨 step 保留见[桌面操控完整屏幕帧跨 Step 保留与区域截图共存](2026-12-17-computer-use-retained-full-screen-frame.md)
  - 测试：
    - `packages/shared/test/computerSchema.test.ts`
    - `apps/agent/test/computer/computerTools.test.ts`
    - `apps/agent/test/core/attachment/pendingImages.test.ts`
    - `apps/desktop/test/computer/computerService.test.ts`
- UI/进程/协议/持久化表面：
  - 不新增工具、UI、worker 帧或持久化字段；工具入口仍是 `computer.observe` / `computer.act` / `computer.app`
  - `observe` 带目标窗口时会激活已有目标窗口（与 `focus` 一致），属于桌面聚焦变化；不带目标时保持只读
  - 仍然不引入自动持续推屏、实时视频或后台无焦点控件操作
- 相关 Note：
  - [桌面操控改为显式目标窗口绑定与自动激活](2026-12-17-computer-use-target-window-activation.md)
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)
  - [对话作为超级入口与桌面操控](../../proposed/feature/2026-12-17-conversation-super-entry-desktop-control.md)

## 决定

- **目标观察成为一等能力**：`ComputerObserve({ targetWindowId, expectedObservationId?, listWindows?, region? })` 先按不透明 id 解析并重新校验真实窗口身份，拒绝自身进程/失效/身份变化目标，再确保目标在前台并按其 bounds 选择显示器截图。这样即使 Answra 自己在前面，模型也能一次调用看到已有 Edge 窗口的整屏截图，而不是 Answra 面板；同时支持可选的 `expectedObservationId` 观察绑定。
- **自身窗口捕获保护增加生效等待**：临时开启 Answra 所有窗口的 `setContentProtection(true)` 后等待 60ms 再 `desktopCapturer.getSources`，让 `WDA_EXCLUDEFROMCAPTURE` 在 DWM 合成帧生效，避免首帧仍把 Answra 面板拍进去；等待可被 `AbortSignal` 取消，恢复逻辑不变。没有可临时切换窗口（例如隐身模式已保护）时不额外等待。
- **同一模型请求只保留最新桌面截图**：`pendingImages` 入队 `source: "computer"` 时移除该会话同批较早的桌面图片再入队；较早帧已过期、保留只会浪费视觉 token 并可能误导模型。read/browser 图片与其他来源上限不变。后续真实会话暴露跨 Step 丢整屏问题后，已由[桌面操控完整屏幕帧跨 Step 保留与区域截图共存](2026-12-17-computer-use-retained-full-screen-frame.md)扩展为完整帧跨 Step 保留、区域截图与完整帧共存。
- **`stable: false` 不再暗示需要重拍**：动作等待稳定超时只是有界等待结束，返回的仍是最新完整帧。模型文本明确“不要仅因 stable=false 重新观察，除非画面明显不完整或需要新视角”，避免每次 focus/key/click 因整屏动画而多一次 observe。
- **工具引导直接操作已有窗口**：`ComputerAct`/`ComputerApp`/`ComputerObserve` 明确告知模型：已有标签页/页面已打开时直接指定已有窗口并点击截图中的标签页/控件；不要点 Windows 任务栏、不要为了切换或打开页面再启动浏览器窗口；`Ctrl+Shift+A` 会被飞书截获，应点击可见标签页或标签搜索控件；有 2 步以上可预测连续动作且不需要中间截图时优先使用 `sequence`（最多 8 步）。
- **保持整屏图像作为模型视觉输入**：模型只能通过图像帧“看屏幕”，本轮不改成持续视频流；改为保证每次观察/动作返回一张完整显示器截图、排除自身窗口、减少重复与同批叠加的无效截图。`observe.region` 仍只作为整屏看不清时的可选放大手段，不替代正常整屏观察。
- 明确不做：本轮不实现持续屏幕推流、实时视频编码、后台无焦点控件操作，也不新增审批门禁；`sequence` 仍限制在同一目标窗口，不开放跨窗口脚本。

## 模块边界

- `packages/shared/src/schema/computer.ts`：只扩展 `observe` 命令 DTO 的可选目标绑定字段，不包含激活细节或截图策略。
- `apps/agent/src/computer/`：只做参数校验、描述引导与结果格式化；不判断前台、不调用平台能力。
- `apps/desktop/src/main/computer/computerService.ts`：负责目标解析/激活/显示器选择/捕获编排；仍不 import Electron/Win32。
- `platform/windows/screenCapture.ts`：只负责自身窗口捕获保护、有界生效等待与屏幕捕获/裁剪/编码；不感知模型语义。
- `apps/agent/src/core/attachment/pendingImages.ts`：只做 per-session 临时图片队列的来源级覆盖与上限控制；不写 transcript、不判断桌面语义。

## 曾考虑的替代方案

- **让 `ComputerObserve` 直接捕获指定窗口的窗口级画面（PrintWindow/WGC 单窗口）**：可以在不抢前台的情况下看后台窗口，但浏览器/硬件加速/UWP 窗口的窗口级捕获兼容性与黑屏风险高，还会引入另一套坐标/裁剪语义；舍弃，先由服务显式激活目标后截整屏，和现有坐标/安全模型一致。
- **观察时临时隐藏/最小化 Answra 主窗口**：可以保证截图没有自身面板，但会造成可见闪烁与窗口状态切换，且可能触发窗口策略/焦点问题；舍弃，继续用系统捕获排除并补足 DWM 生效等待。
- **保留同一步骤所有桌面截图，让模型自己挑最新**：实现简单，但一次响应并行两个 observe 会把两张整屏图都送入下一请求，浪费上下文且较早帧已过期；舍弃，桌面来源按最新帧覆盖。
- **继续要求模型每次先 `focus` 再 `observe`**：多一次模型往返和一次额外截图，且第二次 observe 又可能因前台回到 Answra 而失败；舍弃，`observe(targetWindowId)` 一次完成激活与观察。
- **引入持续屏幕流/自动每步附图替代工具截图**：模型仍需图像帧输入，持续推流会带来编码、带宽与上下文成本，并违背当前“工具是截图唯一来源”的底座边界；本轮先收敛工具截图的数量与正确性，实时视频留作独立评估。
- **放开 `sequence` 跨窗口步骤**：能写更长的跨窗脚本，但扩大误操作风险且难以逐步校验焦点/目标；舍弃，保持同目标窗口短链，跨窗口由模型分步决定并用目标绑定保护。

## 后果与防回退

- 模型在 Answra 前台时可以直接 `ComputerObserve({targetWindowId})` 看到已有 Edge 窗口；不再需要先 focus、再冒第二次 observe 拍到 Answra 面板的风险。
- 自身窗口截图排除多了一个约 60ms 的有界等待；若 Windows 构建不支持捕获保护或目标窗口无法激活，仍返回结构化失败，不会把 Answra 面板当成目标窗口结果。
- 同一模型响应只附最新桌面截图是对既有 `pendingImages` 语义的收窄：以后新增桌面观察来源必须使用 `source: "computer"` 才能参与最新帧覆盖；测试已固定“覆盖旧桌面帧但保留 read/browser 图片”。
- `observe` 带 `targetWindowId` 会改变前台焦点，工具描述已说明；不带目标时仍是只读观察。`expectedObservationId` 校验仍使用原观察登记表与 TTL。
- 模型侧引导只能降低误用概率，不能强制模型绝不尝试飞书冲突快捷键；描述已把“直接点已有标签页/不点任务栏/不重启浏览器/优先 sequence”写成明确操作规则，并继续在实机验收中观察。
- 仍需要真实 Windows 11 多应用/多显示器环境验证：捕获保护等待是否彻底排除 Answra 面板、目标观察自动激活是否稳定、最小化恢复、以及减少重复观察后的真实任务延迟。

## 验证

- `pnpm --filter @answra/shared exec vitest run test/computerSchema.test.ts`：6 通过（含 `observe` 目标窗口合法/非法形状）。
- `pnpm --filter @answra/agent exec vitest run test/computer test/core/attachment/pendingImages.test.ts`：21 通过（含目标观察映射与摘要、`stable:false` 新文案、工具引导、同批桌面截图只留最新帧）。
- `pnpm --filter @answra/desktop exec vitest run test/computer`：64 通过（含 Answra 前台时 `observe(targetWindowId)` 自动激活 Edge 并返回目标为 activeWindow、过期/自身/身份变化目标拒绝、既有动作/序列/捕获测试）。
- `@answra/shared`、`@answra/agent`、`@answra/desktop` typecheck 通过；`pnpm verify`、`pnpm notes:check`、`pnpm roadmap:check` 见最终门禁。
- 尚未在 Windows 11 实机复测：带 `targetWindowId` 的观察在真实 Edge/Answra 层叠下是否不再出现 Answra 面板，以及截图保护等待 60ms 是否足够；记录并跟踪在 RM-0008 实机验收。
