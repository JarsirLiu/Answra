# Note：对话输入框默认显示三行

状态：已实施

## 问题

桌面 AI 对话底部的输入框只有一行高度。输入内容换行后，框内只露出最后一行，上面的输入被滚动出去；用户无法一边核对完整草稿一边继续编辑。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/panels/ConversationComposer.tsx`
  - `packages/ui/src/components/panels/ConversationComposer.css`
- UI 表面：`ChatPanel` 共用的对话输入区（AI 对话、面试对话、回复条展开页都复用该组件）。
- 相关 Note：[tip tap 输入器](../feature/2026-10-15-tiptap-composer-editor.md)

## 根因

- `ConversationComposer` 的 `textarea` 固定 `rows={1}`。
- CSS 只给 `min-height: 22px`（按 18px 行高算正好一行），组件没有自动增高逻辑，内容超过一行只能靠内部滚动。
- 因此换行不是把输入框撑高，而是把已有内容滚出可视区域。

## 修复

- `textarea` 改为 `rows={3}`。
- 行高收敛为 `--composer-line-height`，`min-height` 由 `calc(3 * var(--composer-line-height))` 推导：桌面默认 18px → 54px，紧凑变体只把变量覆盖为 17px → 51px，不再重复写两套高度。
- `max-height` 不变：草稿超过三行后仍在框内滚动，不无限撑高挤占消息区。

## 决定

- 输入框默认可视高度为三行，属于固定高度而不是自动增高；三行足以覆盖常见问题与补充说明，又不会压缩消息流。
- 高度由 CSS 行高推导，不在组件里按字符数计算或动态测量。

## 曾考虑的替代方案

- **保持一行 + 自动增高：** 舍弃。需要额外测量 scrollHeight 并在每次输入后写 style，和 IME/预编辑文本叠加时容易抖动；三行固定高度已经解决「看不见上面的输入」。
- **按内容动态设置 rows：** 舍弃。React 重渲染会把 rows 与滚动位置耦合，粘贴长文本时输入框跳动。
- **无限撑高：** 舍弃。会挤占消息流，长草稿下用户反而看不到回复。
- **只在 ChatPanel 覆盖高度：** 舍弃。输入区是共享组件，其他宿主会得到不一致的一行高度，后续还要再修。

## 后果与防回退

- 输入框初始就占三行；消息区可视高度相应减少约两行，这是用户明确要求的取舍。
- 超过三行后出现内部滚动条，草稿不会丢失。
- 防回退：`FloatingBarApp.conversation.test.tsx` 单独锁住输入框的 `rows=3`；`ReplyBarWindowApp.test.tsx` 仍按 `aria-label` 定位输入按钮，发送、禁用与草稿保留继续覆盖。若以后改回一行，需要先确认用户能同时看到多行草稿。

## 验证

- `pnpm --filter @answra/ui typecheck`
- `pnpm --filter @answra/ui exec vitest run test/FloatingBarApp.conversation.test.tsx test/InterviewDualMode.test.tsx`
- 实机检查：输入多行文字时三行同时可见，第四行开始内部滚动。
