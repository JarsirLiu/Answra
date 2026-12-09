---
id: RM-0006
title: 面试演练 TTS 音色与节奏
status: planned
parent: RM-0002
depends: []
milestone: M2
ref: docs/notes/proposed/feature/2026-11-27-interview-rehearsal-tts.md
updated: 2026-12-09
shipped: []
external: null
---

## 目标

让演练官的声音、语速和停顿更接近真实面试，并支持可配置音色。

## 进展

- [ ] 选定 TTS 预设
- [ ] 接入演练回答
- [ ] 音色与语速配置

## 下一步

先确认 TTS provider 预设与现有语音播放链路的兼容性。

## 验收

演练官回答可以用不同音色播放，语速可调，打断后不残留尾音。

## 风险 / 阻塞

依赖 TTS provider 的可用性与配额。
