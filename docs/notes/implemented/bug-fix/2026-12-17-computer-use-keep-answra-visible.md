# Note：桌面操控观察保留 Answra 自身窗口

状态：已实施

## 问题

捕获前临时启用 Answra 自身窗口的内容保护，并在窗口观察中排除自身进程。这样截图看起来像目标应用已经位于前台，但真实输入仍可能被 Answra 浮层拦截，模型无法判断焦点为什么没有生效。

## 根因

截图可见内容与系统真实前台窗口被人为分离，`activeWindow: null` 同时覆盖了“Answra 在前台”和“没有普通窗口”两种状态。

## 涉及范围

- Windows computer capture 不再临时隐藏 Answra 窗口。
- activeWindow 和窗口列表保留 Answra 自身窗口。
- 观察 DTO 增加 `foreground: answra | other | none`，模型文案要求 `answra` 时先把目标应用带到前台。

## 修复

截图与输入都面对真实桌面，观察结果明确报告系统前台归属。模型可以直接操作 Answra 自身界面，也能识别输入仍可能被助手窗口拦截的情况。

## 决定

按用户要求保留 Answra 窗口可见并允许 computer 工具操作。多显示器拼接仍不在本次范围内。

## 曾考虑的替代方案

- **继续隐藏自身窗口，只增加文字提示**：无法让模型看到并操作 Answra 自身界面，且截图与焦点仍可能不一致，舍弃。
- **隐藏窗口但把自身前台状态单独写入结果**：能减少误判，但不能满足操作 Answra 自身的需求，舍弃。

## 后果与防回退

截图会包含 Answra 自身界面，模型可以操作它。任何需要避免自触发的高风险流程应在产品层增加明确的动作边界。`foreground` 字段必须继续区分 `answra`、`other` 与 `none`，不能再用 `activeWindow: null` 推断焦点。

## 验证

- shared、agent、desktop typecheck 通过。
- computer 测试更新并覆盖 Answra 前台和窗口列表可见性。
- Windows 11 真机仍需验证透明浮层、捕获时序和自身窗口交互。
