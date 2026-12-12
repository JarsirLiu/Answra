---
id: RM-0002
title: 实时语音辅助
status: in-progress
parent: null
depends: []
milestone: M2
ref: docs/notes/proposed/feature/2026-10-12-live-interview-assistant.md
updated: 2026-12-12
shipped: []
external: null
---

## 目标

把面试官或会议中的语音实时转成上下文，并给出可打断的辅助回答。

## 进展

- [x] 本地 VAD/ASR 链路
- [x] 面试演练的文本与语音闭环
- [x] 演练/辅助双模式
- [x] 长语音转录收口（空转录、强切尾块、云端分段上限）
- [ ] 会议场景的实时建议
- [ ] 更低延迟与更自然的打断

## 下一步

先明确会议场景与面试场景的边界，再决定是否复用面试 runtime。

## 验收

会议中开启后能持续转录，并在需要时给出建议，且可随时打断。

## 风险 / 阻塞

会议场景的采集权限与隐私边界尚未定稿。
