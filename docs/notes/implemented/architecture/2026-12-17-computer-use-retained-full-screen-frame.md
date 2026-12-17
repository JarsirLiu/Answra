# Note：桌面操控完整屏幕帧跨 Step 保留与区域截图共存

状态：已实施

## 问题

真实会话（2026-12-17 17:12 `active-chat-conversation`，查找 Edge 中已打开的“阜宁设备哨兵系统”标签页）虽然 73 秒内最终找到了页面，但一次 9 次工具调用的任务里出现了 7 次 `ComputerObserve`：

1. `observe(listWindows:true)` 看整屏并拿到 Edge `window-20`；
2. `focus(window-20)` 已返回整屏完成截图，`stable: false` 仅因有界稳定等待到期；
3. 之后模型连续 6 次 `observe(region)`：顶部标签栏整条（`0,0,1000x60`）、右侧标签（`700,0,180x45`）、误判成地址栏的 `0,30,1000x45`、左半（`0,0,500x55`）、整条但过扁的 `0,0,1000x40`、最后 `610,0,260x45` 才确认“设备...”标签；
4. 最后 `click` 标签页，完成截图显示标题已变为“设备台账 - 阜宁智能设备哨兵系统”。

根因不是动作结果不带截图：`focus`/`click` 的完成观察都带整屏截图。真正的问题是：

- 当前 `pendingImages` 是“下一次请求取走即清空”的临时队列，图片不写入 transcript；图片只注入紧接着的下一次模型请求，之后模型上下文里就再也看不到它。模型在 17:12:50 的思考里明确说“The screenshots I received are very narrow crops... I only received the last screenshot... The earlier screenshots (observation-2) full screen... only latest attached”。
- 一次 `observe(region)` 会把完整屏幕截图替换成窄条区域截图；下一步模型只看到窄条，丢失整屏定位，只能再次观察/裁剪，形成反复截图。
- 20 个标签页在 1280 长边整屏截图中标题被截成“设备...”，模型对是否就是这个标签缺少把握，试图用多次局部裁剪反复确认；即使整屏里已经出现候选标签，也缺少“先点候选再靠完成截图确认”的引导。
- 上一轮新增的“同一模型响应只保留最新桌面截图”只约束同一步骤入队，无法解决跨 Step 图片消失；本轮记录中模型每步只调用一个工具，所以并未触发同批覆盖。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/attachment/pendingImages.ts`：`PendingImage` 增加 `keepForTurn`；完整桌面画面按 session 保留到 Turn 结束，区域截图作为临时图片与完整画面同时附带；4 张上限包含保留帧，保留帧始终排在最前；`clearPendingImages`（下一 Turn 首个 step、请求准备失败/取消、会话释放）同时清理保留帧
  - `apps/agent/src/computer/tools/runtime.ts`：无 `region` 的成功观察以 `keepForTurn: true` 入队；`observe(region)` 作为临时区域截图入队，不覆盖保留的完整画面
  - `apps/agent/src/computer/tools/descriptions.ts`：明确完整桌面画面在本回合后续每个模型请求中都会附带、区域截图是额外放大视图不替换整屏、同一响应只保留最新整屏与最新区域截图；补充“不要对整屏已可见的标签反复做重叠区域裁剪确认，可先操作候选并由完成截图确认”
  - 测试：
    - `apps/agent/test/core/attachment/pendingImages.test.ts`
    - `apps/agent/test/computer/computerTools.test.ts`
    - `apps/agent/test/core/agent/providerStepRunner.test.ts`
- UI/进程/协议/持久化表面：
  - 仍只走内存 `pendingImages`，不写 transcript、worker 帧、SQLite 或磁盘；图片字节不进入工具结果、事件或 `session_items`
  - 本回合每一步模型请求都会多带一张最新完整桌面帧（若已有桌面观察），每步请求 token 成本小幅上升，但不跨请求累积历史图片；模型每步只看到“当前最新整屏 + 本步新增图片”
  - 不改变工具入口、截图捕获实现（仍为 Electron `desktopCapturer` 整显示器一次抓取）、截图分辨率或审批边界
- 相关 Note：
  - [桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)
  - [桌面操控目标窗口观察、自身截图排除与重复截图收敛](2026-12-17-computer-use-targeted-observe-and-screenshot-efficiency.md)
  - [桌面操控改为显式目标窗口绑定与自动激活](2026-12-17-computer-use-target-window-activation.md)
  - [可复用的桌面操控执行底座](../../proposed/architecture/2026-12-17-reusable-computer-use-foundation.md)

## 决定

- **完整屏幕帧在本 Turn 内粘性保留**：`ComputerObserve`/`ComputerAct`/`ComputerApp` 返回的完整显示器截图（观察 DTO 无 `region`）标记 `keepForTurn: true`，在 session 状态里单独保存为最新完整帧。`takePendingImages` 每次请求都返回它并保留在 session 中，直到下一 Turn 首个 step 的 `clearPendingImages`、请求失败/取消清理或会话释放。这样模型每个规划步骤都能看到执行完后的当前整屏，不因下一步调用了非桌面工具或区域观察而丢失屏幕。
- **区域截图与完整屏幕共存**：`observe(region)` 只产出临时区域截图，不替换粘性完整帧；下一次请求同时附带“完整屏幕（最新一帧）”与“桌面区域截图（局部放大）”。完整帧始终排在批次首位并占用 4 张上限中的 1 张，避免被其他图片挤掉；同一 step 内新的桌面来源截图仍只保留最新区域裁剪。
- **继续不落盘**：粘性帧只存在 agent 进程内存，不写 transcript、事件、SQLite；写进 transcript 会让每轮请求重放历史截图并放大持久化/远程帧体积，成本远高于当前每步只带一张最新整屏。
- **引导减少无意义裁剪**：工具描述明确区域截图不会替换整屏，并提醒模型：整屏已给出候选目标（哪怕标签标题被截断）时优先动作并用完成截图确认，不要连续做重叠区域裁剪。
- 明确不做：不把历史截图永久放进 transcript；不改多显示器拼接、WGC 常驻捕获或截图分辨率；不引入持续视频流；不新增审批门禁。

## 模块边界

- `apps/agent/src/core/attachment/pendingImages.ts`：只管理 per-session 内存图片批次与保留帧生命周期；不写 transcript、不判断工具语义。
- `apps/agent/src/computer/tools/runtime.ts`：根据观察是否有 `region` 标记完整帧与区域裁剪；不感知前台或平台捕获。
- `apps/agent/src/computer/tools/descriptions.ts`：只做模型可见行为引导。
- `providerStepRunner` 无需改接口：仍按 step 取一次 `pendingImages` 注入请求；`clearPendingImages` 仍负责 Turn 边界与失败清理。

## 曾考虑的替代方案

- **把每张桌面截图写入 transcript/tool result 持久化**：模型可以回看全部历史截图，但会让每轮模型请求重放多张历史图片，放大 SQLite/远程帧体积并触碰“图片字节不进入 tool result/事件/session_items”的既有边界；舍弃，改用仅保留最新完整帧的内存粘性机制。
- **每步只附带上一工具步骤的截图（现状）**：区域截图会顶掉整屏，模型跨 step 丢失全屏上下文；本轮真实记录已经证明会导致重复观察；舍弃。
- **把本 Turn 所有区域截图都保留下来逐个回放**：能让模型对照多个裁剪，但 20 次调用会累积大量图片 token，且旧裁剪易误导；舍弃，只保留最新完整帧 + 当前 step 最新区域裁剪，历史裁剪可由完整帧重新观察。
- **只靠提示词要求模型不要连续裁剪**：无法弥补图片在下一步消失的事实；提示词仅作为辅助，核心修复仍是粘性完整帧；舍弃单独使用提示词。
- **提高截图分辨率替代保留机制**：1921×1201 缩到 1280 长边确实让小字偏小，但无法解决跨 step 丢图；本轮保留整屏与裁剪共存，分辨率调整留作独立评估。

## 后果与防回退

- 模型在每一规划步都能看到本回合最新完整屏幕截图；区域观察只增加一张临时放大图，不再让整屏从上下文中消失。
- 每个带过桌面观察的 Turn 后续每个模型请求固定多一张整屏图片（约数百至千余视觉 token）；因为不写历史，请求体积不会随步数线性增长。
- `takePendingImages` 的语义变化：完整桌面帧取走后仍保留，临时图片取走后清空；以后新增“跨 step 保留”的图片来源必须带 `keepForTurn: true` 并明确清理边界，测试已固定 Turn 首个 step 清理与同 Turn 多 step 重复附带。
- 区域裁剪的标签顺序依赖 `keepForTurn`：新增桌面来源若未标记会被当作临时截图，不会替换完整帧；测试已固定“完整帧 + 区域裁剪”顺序与 4 张上限。
- 仍需要真实 Windows 11 任务复测：确认模型在拥有粘性整屏后是否明显减少连续裁剪观察。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/attachment/pendingImages.test.ts test/computer/computerTools.test.ts test/core/agent/providerStepRunner.test.ts`：44 通过，覆盖完整帧跨 take 保留、区域裁剪不替换完整帧、完整帧占位上限、Turn 首个 step 清理、同 Turn 连续 step 请求都附带完整帧，以及工具入队与文案。
- `pnpm verify` 通过：agent 1329（+4）、desktop 681、cli 727 等；`pnpm notes:check`、`pnpm roadmap:check` 通过。
- 已重新构建 `apps/desktop/out/main`（含 agent `worker.cjs`）；运行中的桌面端需重启后才能加载新 Agent worker。
- 未在 Windows 11 实机复测本轮新行为；现有通用屏幕坐标输入与捕获保护等待仍需按 RM-0008 实机验收（目标窗口观察已由[桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)取代）。
