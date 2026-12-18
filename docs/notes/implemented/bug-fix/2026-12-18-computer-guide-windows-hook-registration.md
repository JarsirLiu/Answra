# Note：ComputerGuide Windows 输入钩子注册失败

状态：已实施

## 问题

Windows 上显示 `ComputerGuide` 时，Koffi 注册低层鼠标/键盘回调使用了裸 `proto` 类型。Koffi 3.x 要求延迟调用的回调注册为回调指针类型，因此引导层在安装用户接管监听时抛出 `Unexpected ... type, expected <callback> * type`，工具 fail-closed，模型收到失败后反复重试。

## 根因

`koffi.register` 的第二个参数描述的是持久回调指针，代码传入了回调函数原型本身。Koffi 在运行时拒绝该类型，异常发生在窗口显示前的用户活动监听阶段。

## 涉及范围

- Windows `ComputerGuide` 用户接管监听。
- Koffi `SetWindowsHookExW` 回调注册和释放。
- 不改变坐标契约、透明窗口策略、输入穿透或标注渲染。

## 决定

使用 `koffi.pointer(proto)` 注册持久回调，并继续在 hook 成功后保留回调直到 `UnhookWindowsHookEx` 完成。这样保持用户输入清除标注的生命周期和失败清理语义不变。

## 修复

`userActivityMonitor.ts` 通过 `koffi.register(callback, koffi.pointer(input.prototype))` 注册鼠标和键盘回调。安装失败时仍立即注销已注册回调，释放失败时继续保留回调引用，避免原生回调悬空。

## 取舍

保留 fail-closed 行为，避免在无法监听用户接管时显示无法自动清除的蒙板。

## 曾考虑的替代方案

- **去掉用户活动监听，始终显示蒙板直到 TTL 到期**：无法满足用户操作电脑后立即消失的交互约定，舍弃。
- **改用定时器轮询鼠标位置**：无法可靠覆盖键盘、滚轮和低层用户输入，增加持续 CPU 开销，舍弃。
- **将 hook 回调改成一次性临时注册**：Windows hook 在调用返回后仍会异步回调，不能保证生命周期安全，舍弃。

## 后果与防回退

引导层现在可以在 Windows 上完成 hook 安装并在用户输入后清除。后续修改 Koffi callback 类型时必须同时验证真实 `SetWindowsHookExW` 安装和释放，不能只依赖 mock hook 测试。

## 验证

- Windows 本机通过真实 `SetWindowsHookExW` 安装并释放鼠标、键盘 hook。
- desktop 类型检查通过。
- `userActivityMonitor`、`computerOverlay`、`computerService` 测试共 44 项通过。
- Electron full profile 主进程 bundle 构建通过。
