---
id: RM-0009
title: "按需桌面标注与透明引导层"
status: in-progress
parent: null
depends: []
milestone:
ref: docs/notes/implemented/feature/2026-12-17-computer-overlay-assistant.md
updated: 2026-12-18
shipped: []
external: null
---

## 目标

让模型通过独立的 `ComputerGuide` 工具按需显示 Answra 的透明圈选、轨迹和区域提示。模型未调用该工具时不创建蒙板。模型以最新整屏截图像素给出标注位置，服务端转换为引导层内部显示坐标。

## 进展

- [x] 冻结共享引导场景 DTO 和有限图形原语
- [x] 新增 `computer-overlay` 非激活、鼠标穿透窗口
- [x] 新增 `ComputerGuide` 工具并实现标注场景 TTL 清理
- [x] 接入截图捕获保护、窗口销毁和 Agent 断开清理
- [x] 新增独立最小权限 preload 和 UI Canvas renderer
- [x] 用户 hook 过滤 SendInput 合成事件并清理标注
- [x] 用户移动鼠标、按键或切换前台窗口时清理引导层
- [x] ComputerGuide 模型参数改为最新整屏截图像素坐标，与 ComputerAct 一致（2026-12-18）
- [ ] 验证 Windows 11 当前显示器和混合 DPI 坐标重合

## 下一步

运行目标包测试与类型检查，并完成 Windows 11 实机验收。AI 操作期间不新增后台模式配置，沿用现有主窗口呼出方式。

## 验收

- `ComputerGuide` 显示的圈选、箭头、路径和区域框与 ComputerAct 坐标重合。
- 未调用 `ComputerGuide` 时不创建或显示蒙板，用户操作电脑后当前蒙板立即消失。
- 引导层不抢焦点、不拦截鼠标和键盘，截图不包含引导层。
- 标注清空、TTL 到期、用户输入、前台切换、Agent 断开和应用退出后场景清理，无残留窗口或动画。
- 自动化测试覆盖 schema、窗口策略、场景替换和清理。
- Windows 11 实机验证当前显示器、混合 DPI、全屏窗口和任务栏。

## 风险 / 阻塞

捕获保护和全屏独占窗口在不同 Windows 版本上的行为需要实机确认。引导层只按需显示，默认 TTL 为 5 秒，避免增加桌面合成负担。
