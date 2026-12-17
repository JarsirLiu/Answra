---
id: RM-0009
title: "后台桌面操控与透明引导层"
status: planned
parent: null
depends: []
milestone:
ref: docs/notes/proposed/feature/2026-12-17-computer-overlay-assistant.md
updated: 2026-12-17
shipped: []
external: null
---

## 目标

让模型通过独立的 `ComputerGuide` 工具按需显示 Answra 的透明圈选、轨迹和区域提示。模型未调用该工具时不创建蒙板。引导层与真实输入共享当前显示器的 0~1000 坐标，不抢焦点、不拦截输入，也不进入 AI 截图。

## 进展

- [ ] 冻结共享引导场景 DTO 和有限图形原语
- [ ] 新增 `computer-overlay` 非激活、鼠标穿透窗口
- [ ] 新增 `ComputerGuide` 工具并实现标注场景 TTL 清理
- [ ] 接入截图捕获保护、窗口销毁和 Agent 断开清理
- [ ] 验证 Windows 11 当前显示器和混合 DPI 坐标重合

## 下一步

先完成提案评审和共享场景契约，再实现透明窗口与主进程生命周期。AI 操作期间不新增后台模式配置，沿用现有主窗口呼出方式。

## 验收

- `ComputerGuide` 显示的光圈、轨迹和区域框与实际 ComputerAct 坐标重合。
- 未调用 `ComputerGuide` 时不创建或显示蒙板，用户操作电脑后当前蒙板立即消失。
- 引导层不抢焦点、不拦截鼠标和键盘，截图不包含引导层。
- 动作完成、取消、超时和 Agent 断开后场景清理，无残留窗口或动画。
- 自动化测试覆盖 schema、窗口策略、场景替换和清理。
- Windows 11 实机验证当前显示器、混合 DPI、全屏窗口和任务栏。

## 风险 / 阻塞

捕获保护和全屏独占窗口在不同 Windows 版本上的行为需要实机确认。引导层默认低频短 TTL，避免增加桌面合成负担。
