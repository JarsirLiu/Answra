# Note：Markdown 表格在窄面板里被压扁、无法横向滚动

状态：已实施

## 问题

悬浮 AI 对话面板的内容区只有约 300px 宽。模型输出的多列 GFM 表格不会溢出，而是被压成每列 41–63px：英文按键断行（`Browser Use` 显示成 `Br / ow / ser / Us / e`），整张表挤在一起；用户也找不到可用的横向滚动。

这与 [回复与思考内容统一流式 Markdown](../feature/2026-10-12-reply-markdown-streaming.md) 中「长表格可以横向滚动」的结论相反，属于该结论一直未真正生效。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/chat/TextResponse.module.css`：表格宽度与单元格宽度上限。
  - `packages/ui/test/TextResponse.test.tsx`：表格布局的 CSS 契约守卫。
- UI/进程/协议/持久化表面：只改 AI 正文里的 GFM 表格渲染；不动 transcript、IPC 和持久化。
- 不涉及工作区 Markdown 预览（`WorkspacePanel.css` 的表格规则）与代码块滚动，它们本来就是另一套更宽的面板约束。

## 根因

1. `.tableScroll` 声明了 `overflow-x: auto`，但 `.prose table` 没有宽度下限。表格的自动布局会把总宽压到容器宽度，实测 `clientWidth = scrollWidth = 300`，滚动容器里永远没有可滚动内容。
2. `.prose` 的 `overflow-wrap: anywhere` 让被压到 41px 的单元格按字母断行，放大了「挤」的观感；它本身不是根因，只是让压扁的后果更明显。
3. 原有测试只断言 `.tableScroll` 这个 DOM 结构存在。jsdom 没有布局引擎，读不到 `scrollWidth`，所以「结构在、功能不在」的状态可以一直通过。

## 修复

- `.prose table` 改为 `width: max-content; min-width: 100%`：列宽由内容决定，窄表仍以 100% 下限通栏，宽表超出面板时由 `.tableScroll` 真正横向滚动。
- `.prose th, .prose td` 增加 `max-width: 13em`：给长段落列封顶。没有上限时 `max-content` 会把整段排成一行，把表格拉到上千 px；到上限后正常换行，其余列仍按内容分配。字号与内边距同步收敛到 [对话内容字号尺度](../architecture/2026-12-06-conversation-typography-scale.md)。
- `.tableScroll` 的 `overflow-x: auto` 保持不变；不修改 `.conversation` 的纵向滚动与 `overflow-x: hidden`，横向滚动责任只落在表格自己的容器里。
- 新增 CSS 契约用例，锁住「外层可滚 + 表格按内容展开 + 100% 下限 + 单元格封顶」四个条件。

## 决定

- 表格宽度策略固定为「内容优先 + 100% 下限 + 单列 13em 上限」，不引入按列数或按面板宽度切换的第二套规则。
- 横向滚动只发生在 `.tableScroll` 内，不让整个消息流出现横向滚动。
- 不用 JS 测量列宽或计算表格宽度：流式期间每个增量都会重排，测量结果会抖动，也增加渲染成本。
- 单元格继续继承 `.prose` 的 `overflow-wrap: anywhere`；超长 URL 在封顶列内折行，不撑破表格。

## 曾考虑的替代方案

- **只给单元格加 `min-width: 8em`：** 舍弃。实测四列被强制成 100/100/100/100，长文本列反而更窄、更高，失去按内容分配的能力。
- **只给 table 加 `width: max-content`：** 舍弃。长段落列会把整段排成一行，实测表格宽 1403px，横向滚动距离过大。
- **给 table 加固定 `min-width: 36em`：** 舍弃。两列的短表格也会被拉到 450px 并强制出现滚动条。
- **用 JS 计算每列内容宽度再写内联样式：** 舍弃。流式期间反复测量、抖动，且把布局事实搬进组件状态。
- **加宽对话面板或允许拖动改变宽度：** 舍弃。窄面板是产品形态，不是表格渲染契约能解决的问题；本次只修表格自身。

## 后果与防回退

- 宽表格在表格区域内横向滚动；300px 内容区、截图同款四列表格实测宽 578px，列宽 129/150/150/150，长段落列在 150px 处换行。
- 窄表格保持通栏：两列表格实测 300px、`scrollWidth = 300`，不会出现多余滚动条；六列窄表格同样铺满。
- `width: max-content` + 单元格 `max-width` 依赖 Chromium 的表格布局。桌面 renderer 锁定 Electron 35，升级 Electron 后若表格行为变化，按本 Note 的实测数据复验。
- 不要把 `width: max-content` 单独使用，也不要给整个 `table` 设固定最小宽度；两者都会分别退回「表格过宽」或「窄表被强制滚动」。
- jsdom 测不了布局，回归保护是 `TextResponse.test.tsx` 的 CSS 契约用例；真实滚动行为仍需 Windows 实机或截图验收。

## 验证

- Chromium 实测（300px 容器，使用截图同款四列表格）：
  - 未加宽度约束前：`table = 300`，列宽被压到 `41/63/136/59`，`scrollWidth = 300`，无法滚动。
  - 加 `max-content + 100%` 后（16em 上限）：`table = 743`，列宽 `142/200/200/200`，可横向滚动，但表格仍偏大。
  - 收敛到 13em 上限 + 11.5px 字号后：`table = 578`，列宽 `129/150/150/150`，`scrollWidth = 578 > clientWidth = 300`，可横向滚动且明显更紧凑。
- 两列表格：`table = 300`，`scrollWidth = 300`，无多余横向滚动。
- 六列窄表格：`table = 300`，正常铺满。
- `pnpm --filter @answra/ui exec vitest run test/TextResponse.test.tsx`：4 个用例通过。
- `pnpm verify` 与 `pnpm notes:check`：随本次提交执行全量门禁。
