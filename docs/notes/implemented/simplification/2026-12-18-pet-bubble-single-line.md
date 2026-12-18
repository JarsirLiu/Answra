# Note：桌宠回复气泡改为单行最新摘要

状态：已实施

## 问题

桌宠回复气泡沿用多行预览：固定 `244px` 宽、最高 `84px`，最多展示回复末尾 140 字并靠程序化滚动贴底。实机看起来是一大块多行文本，像把历史内容都塞进了气泡；用户要求只保留最新回复的一行简短提示，不要大框和多行排版。

## 涉及范围

- 气泡文本投影：`packages/ui/src/pet/speech.ts`
- 气泡组件与样式：`packages/ui/src/pet/PetBubble.tsx`、`packages/ui/src/pet/PetOverlay.css`
- 测试：`packages/ui/test/petSpeech.test.ts`、`packages/ui/test/browser/petLayout.browser.test.tsx`
- 相关 Note：[桌宠气泡贴近宠物并跟随最新回复](../bug-fix/2026-12-16-pet-bubble-follows-latest-reply.md)（位置约束保留，内容与尺寸约束由本 Note 收口）

## 决定

- 气泡只展示最新回复末尾最多 20 个字符（超出前置 `…`），仍经 Markdown 清理与空白折叠；来源仍只认当前流式/刚收口的 assistant 消息，历史回放与切换会话不触发。
- 气泡改为单行胶囊：`width: max-content`、`max-width: 244px`、`white-space: nowrap`、`text-overflow: ellipsis`、`border-radius: var(--ctl-radius-pill)`；短回复贴合内容，不再固定 244px 宽。
- 移除 `max-height`、多行滚动与 `PetBubble` 的程序化贴底逻辑；入口弧展开时的上移让位与贴边平移保持不变。

## 移除内容

- 气泡的 `140` 字长预览预算与 `max-height: 84px` 多行区域。
- `PetBubble` 的 `useLayoutEffect` / `scrollTop = scrollHeight` 贴底逻辑。

## 重新引入条件

只有产品明确要求桌宠气泡承载可阅读的多行正文，并重新评估透明置顶窗口的正文暴露与布局占用后，才恢复多行气泡；只调整文案长度或省略样式不触发恢复。

## 曾考虑的替代方案

- **保留 140 字内容，只用 CSS 单行省略：** 舍弃。CSS 省略会截掉文本末尾，反而看不到最新内容；同时在文本层继续传长历史片段没有意义。
- **只改 CSS 不改文本投影：** 舍弃。20 字左右才适合一行胶囊，长文本仍会频繁触发省略并增大 IPC 内容。
- **把气泡改回固定 244px 宽：** 舍弃。短回复也被拉成大框，正是用户反馈的“框很大”。

## 后果与防回退

- 气泡只显示最新回复的尾部摘要，完整正文仍在对话面板；历史消息不进入气泡投影。
- 后续不要把 `PET_BUBBLE_MAX_CHARS` 放大回百字级，也不要重新加回多行滚动；如需更长内容应打开面板而不是扩气泡。
- 气泡宽度随内容收缩，贴边只用 `contentShiftX` 平移，不能再按固定 244px 推算中心。

## 验证

- `packages/ui/test/petSpeech.test.ts`、`useConversationSpeech.test.tsx`、`usePetSpeechPublisher.test.tsx`、`FloatingBarApp.pet.test.tsx` 通过。
- `packages/ui/test/browser/petLayout.browser.test.tsx`：真实 Chromium 断言气泡为 `nowrap` 单行、高度小于 40px、宽度不超过 244px，长文本以省略收口而不滚动，位置约束仍成立。

后续变更（2026-12-18）：气泡文本改为只取最新回复段并渲染单行 Markdown，移除 20 字硬截断与右侧省略，改为超宽时裁剪开头并在左侧显示 `…`，见 [桌宠气泡只取最新回复段并渲染单行 Markdown](../feature/2026-12-18-pet-bubble-markdown-latest-reply.md)。上面关于 20 字预算与不解析 Markdown 的约束已被取代；单行胶囊、贴合内容、位置与 `margin: 0` 约束继续有效。
