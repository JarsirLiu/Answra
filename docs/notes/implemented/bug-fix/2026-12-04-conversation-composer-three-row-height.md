# Note：对话输入框单行起步、随内容增高到三行

状态：已实施

## 问题

桌面 AI 对话底部的输入框只有一行高度。输入内容换行后，框内只露出最后一行，上面的输入被滚动出去；用户无法一边核对完整草稿一边继续编辑。

首版把输入框改成固定三行高度，但用户要的是「三行是**最多换行高度**」：空输入时不占三行，只有草稿换行才逐行撑高，到三行封顶后内部滚动。固定三行既多占消息区，又让短消息显得空。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/panels/ConversationComposer.tsx`
  - `packages/ui/src/components/panels/ConversationComposer.css`
- UI 表面：`ChatPanel` 共用的对话输入区（AI 对话、面试对话、回复条展开页都复用该组件）。
- 相关 Note：[tip tap 输入器](../feature/2026-10-15-tiptap-composer-editor.md)

## 根因

- `ConversationComposer` 的 `textarea` 固定 `rows={1}` 且没有自动增高逻辑，内容超过一行只能靠内部滚动。
- 首版修复把 `rows` 写成 3、`min-height` 写成三行，等价于「恒定三行」，不是用户想要的高度上限。

## 修复

- `textarea` 回到 `rows={1}`，`min-height` 收敛为一行：`var(--composer-line-height)`（桌面 18px，紧凑变体 17px）。
- `max-height` 改为 `calc(3 * var(--composer-line-height))`：三行是上限，不再是初始高度。
- 用 CSS `field-sizing: content` 让排版引擎按内容决定高度：内容增减即时收缩/展开，超过三行由 `max-height` 钳制、`overflow-y: auto` 接管滚动。
- 桌面锁定 Electron 35（Chromium 134），`field-sizing` 自 Chromium 123 起可用，不需要兼容分支或 JS 兜底。

## 决定

- 单行起步、三行封顶；高度只由 CSS 行高、`field-sizing` 与 `max-height` 决定，不按字符数或行数估算。
- 不在组件里测量 `scrollHeight`、不写内联高度、不引入防抖或第二份高度状态。

## 曾考虑的替代方案

- **固定三行高度：** 已实施后按用户反馈回退。空输入时多占两行消息区，且不符合「最多三行」的语义。
- **JS 测量 `scrollHeight` 并写 `height`：** 舍弃。需要 layout effect、额外 ref 与 lint 抑制；宽度变化不会自动重测，测试也只能断言写回的像素值，验证的是实现而非行为。`field-sizing` 已由 Chromium 原生提供，没必要自建。
- **按内容动态设置 `rows`：** 舍弃。React 重渲染会把 `rows` 与滚动位置耦合，粘贴长文本时输入框跳动。
- **无限撑高：** 舍弃。会挤占消息流，长草稿下用户反而看不到回复。
- **只在 ChatPanel 覆盖高度：** 舍弃。输入区是共享组件，其他宿主行为必须一致。

## 后果与防回退

- 空输入时输入框只占一行，草稿换行时逐行增高，第四行起出现内部滚动条，草稿不会丢失。
- 测量与滚动全部由排版引擎完成，IME 预编辑、粘贴和多行输入走同一条路径；`useFitContent` 的 `ResizeObserver` 会跟随高度变化调整窗口。
- 防回退：`FloatingBarApp.conversation.test.tsx` 锁住 `rows=1`（不预占三行）。jsdom 没有布局引擎，自动增高与三行封顶由实机验收兜底；改回固定高度会先破坏 `rows` 断言和本 Note 的验收步骤。

## 验证

- `pnpm --filter @answra/ui exec vitest run test/FloatingBarApp.conversation.test.tsx test/InterviewDualMode.test.tsx`
- `pnpm --filter @answra/ui typecheck`
- 实机检查（已验收）：空输入一行高；输入到两、三行时输入框逐行增高；第四行开始在框内滚动；删回一行后高度收回；中文输入法预编辑时高度不跳。
