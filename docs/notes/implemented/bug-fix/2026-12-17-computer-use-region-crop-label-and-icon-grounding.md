# Note：修正桌面区域观察文案并补充小图标点击引导

状态：已实施

## 问题

2026-12-17 18:52 的真实会话（`active-chat-conversation`）要求“打开我的电脑浏览器，搜一下 agent，用 computer use 工具”。聊天历史显示工具执行本身全部成功：`ComputerObserve` 返回完整桌面截图与窗口列表（其中已有 `Microsoft Edge` 窗口），`ComputerAct` 的点击/按键均按模型给出的归一化坐标准确注入，但触发的是 Windows 搜索面板（`SearchHost.exe`）和 Microsoft Store，而不是任务栏上的 Edge 图标；模型连续 12 次工具调用都在猜任务栏图标坐标，最后被用户取消。

排查发现两处模型可见信息缺口：

1. `formatComputerObservation` 在区域观察（`observe.region`）时仍把裁剪图写成 `attached as the latest full desktop frame`，与“区域裁剪只是附加放大图、最新完整帧仍单独保留”的契约矛盾；并且裁剪图没有给出像素坐标回映射到整屏归一化坐标的方法，模型在缩放图里估算任务栏图标位置时容易算错。
2. 工具说明强调“点击可见任务栏/托盘图标”，却没有提醒小图标在 1280 长边整屏截图里极易误读，也没有给出误点相邻图标后的可靠退路（用区域裁剪精确定位，或改用 Windows Start/Search 键入应用名）。区域观察说明还写着“不要重复裁剪确认标签”，反而抑制了对模糊小图标做放大定位。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/computer/tools/format.ts`：区域观察时截图行明确为裁剪细节图（完整帧若保留仍单独附带），并在 `screenshotRegion` 行输出 `x_full = region.x + px / cropWidth * region.width`、`y_full = region.y + py / cropHeight * region.height` 映射。
  - `apps/agent/src/computer/tools/descriptions.ts`：补充整屏归一化坐标公式、小任务栏/托盘图标先区域放大或改用 Start/Search 的引导，以及误点相邻图标后不要继续盲猜。
  - `apps/agent/test/computer/computerTools.test.ts`：更新裁剪观察文案断言并覆盖新引导。
- 相关 Note：[桌面操控改为纯屏幕坐标输入并移除目标窗口模式](../simplification/2026-12-17-computer-use-generic-screen-input.md)。

## 决定

- 区域观察的截图附带说明必须明确它是裁剪细节图，并直接给出裁剪图像素到整屏归一化坐标的换算公式。
- 工具说明补充小图标精确定位与误点后的退路：先区域放大，仍不确定就用 Windows Start/Search 键入应用名，不连续盲猜坐标。

## 根因

- 区域观察仍沿用整屏截图文案，且缺少裁剪像素回整屏坐标的显式映射。
- 工具引导只给出“点任务栏图标”这一条路径，对视觉定位误差大、小图标分辨难的真实模型行为缺少纠正策略。

## 修复

- 区域观察的截图行改为 `attached as a cropped detail view (any retained full desktop frame remains attached separately)`，不再声称裁剪图是完整桌面帧。
- 区域观察文本直接给出从裁剪图像素到整屏归一化坐标的换算公式。
- 工具说明增加：整屏截图坐标换算公式；小图标不确定时先用区域裁剪并按公式换算；点击落到相邻控件后改用 Start/Search 键入应用名，而不是重复盲猜；区域说明改为在细节太小或难以准确点击时使用裁剪。

## 曾考虑的替代方案

- **只改工具说明、不改观察文案**：无法消除裁剪图被误称为完整帧的矛盾，也缺少精确回映射，舍弃。
- **提高整屏截图分辨率上限**：能缓解小图标模糊，但会增加模型视觉 token 与传输体积，且不能解决裁剪图坐标换算；保留 1280 上限并强化区域裁剪路径。
- **增加任务栏/窗口定向命令**：与纯屏幕坐标输入的产品决定冲突，舍弃。
- **引入 UI Automation 控件树点击**：属于另一条独立能力路线，本轮不引入。

## 后果与防回退

- 模型在区域观察时能明确区分裁剪细节图与保留的完整桌面帧，并可把裁剪图像素精确换算回整屏归一化坐标。
- 误点相邻图标时模型有明确退路（区域放大 / Windows Start/Search），减少无意义连续盲点；本轮不改变共享 schema、输入注入或窗口语义。
- 防回退：区域观察的格式化测试固定新文案与映射公式，工具描述测试固定 Start/Search 与区域裁剪引导。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/computer`：16 通过。
- `pnpm exec biome check apps/agent/src/computer apps/agent/test/computer`：通过。
- 全量 `pnpm verify` 已通过（biome 1689 文件、所有包 typecheck、db:check、vitest、profiles/architecture/tokens 检查）；本修复另需重跑受影响包测试与 typecheck。
