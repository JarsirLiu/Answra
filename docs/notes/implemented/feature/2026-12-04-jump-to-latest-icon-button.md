# Note：「最新回复」浮层改为透明图标按钮

状态：已实施

## 问题

消息流向上滚动、不再跟随新回复时，底部会浮出一个「↓ 最新回复」胶囊按钮。它固定在消息流底部中央，宽度接近 100px，背景是不透明玻璃色，正好压住最后几行正文；用户读到底部时文字被遮住。

## 影响表面

- 消息流浮动入口（桌面 AI 对话、回复条展开页、面试对话共用的 `MessageStream`）。
- 点击行为不变：平滑滚到底部并恢复自动跟随。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/chat/MessageStream.tsx`
  - `packages/ui/src/components/chat/MessageStream.module.css`
  - `packages/ui/test/ReplyBarWindowApp.test.tsx`
- 相关 Note：[会话架构速查](../../../../.agents/skills/answra-arch/SKILL.md) 的 UI 投影分层。

## 决定

- 按钮从「图标 + 文字」胶囊改为 26px 圆形纯图标按钮，图标使用 `ChevronsDown`（向下双箭头）：这是消息流「跳到最新/底部」的常见语义，比三个点更不容易被误解为「更多操作」。
- 直接用 `IconButton` 原语（`md` 档正好 26px，`label="定位到最新回复"`），不再手写 `<button>` 的尺寸、命中区、hover 与过渡；组件 CSS 只保留定位、圆形与玻璃外观。焦点态回到全局 `--focus-ring`，不再单独用 `--mint` 画描边。
- 背景改为 `color-mix(in srgb, var(--glass) 45%, transparent)`，保留 6px 背景模糊；没有边框和投影，尽量让底下正文透出来。
- `aria-label` 仍为「定位到最新回复」，读屏与测试定位不变；视觉上不再渲染「最新回复」文字。
- hover 时背景升到 78%，保证图标可辨识；focus-visible 仍使用 `--mint` 描边。

## 曾考虑的替代方案

- **三个点（`Ellipsis`）：** 舍弃。三个点在通用 UI 里表示「更多操作」，放在消息流底部会被当成菜单入口，语义不如向下双箭头明确。
- **只保留向下单箭头、继续带文字：** 舍弃。问题出在胶囊宽度和文字占用，单箭头加文字仍然会压住正文。
- **保持胶囊但降低透明度：** 舍弃。背景再透明，文字本身仍是不透明前景，遮住的就是正文最关键的一行。
- **移到右下角避开正文：** 舍弃。居中是「跳到最新」的既有位置预期，改到角落会让用户找不到；缩小并透明已能解决遮挡。

## 后果与防回退

- 浮层只占 26px 圆形区域，正文在按钮下方仍可读；hover/focus 时恢复足够对比。
- 按钮没有可见文字，依赖 `aria-label` 保持可访问名称。
- 防回退测试：`ReplyBarWindowApp.test.tsx` 断言按钮仍可通过「定位到最新回复」找到，且页面不再渲染「最新回复」文字。

## 验证

- `pnpm --filter @answra/ui typecheck`
- `pnpm --filter @answra/ui exec vitest run test/ReplyBarWindowApp.test.tsx`
- 实机检查：上滑后按钮出现，正文可透过按钮背景阅读；点击后回到底部并恢复跟随。
