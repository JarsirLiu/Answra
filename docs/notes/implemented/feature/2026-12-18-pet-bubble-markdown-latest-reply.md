# Note：桌宠气泡只取最新回复段并渲染单行 Markdown

状态：已实施

## 问题

用户追问桌宠回复气泡是否只显示一行、是否会累积工具调用等前面的回复，并要求气泡支持 Markdown 渲染。排查发现两个问题：

1. **多步回复文本累积。** 同一条 assistant 消息在工具调用前后会产生多个 text part；`conversationView.message.text` 用 `textFromConversationParts` 把所有 text part 拼接起来，`useConversationSpeech` 直接发布整段拼接结果。即使气泡只截最后一段字符，最后一段较短时仍会把前面步骤的过渡回复带进气泡；工具调用前后的多段文本也会被当成一条不断累积的正文。
2. **Markdown 丢失或按原样显示。** `toBubbleText` 去掉行内代码与链接语法，却保留 `**加粗**`、`~~删除线~~` 等原始符号，`PetBubble` 又按纯文本渲染，用户看到的是未解析的 Markdown 源码；同时按 20 个字符硬截断会直接切断 Markdown 定界符，无法交给渲染器安全解析。

## 涉及范围

- 气泡文本来源：`packages/ui/src/app/useConversationSpeech.ts`、`packages/ui/src/app/conversationParts.ts`
- 气泡 Markdown 投影：`packages/ui/src/pet/speech.ts`、`packages/ui/src/app/usePetSpeechPublisher.ts`
- 气泡渲染与单行裁剪：`packages/ui/src/pet/PetBubble.tsx`、`packages/ui/src/pet/PetOverlay.css`
- 测试：`packages/ui/test/petSpeech.test.ts`、`packages/ui/test/usePetSpeechPublisher.test.tsx`、`packages/ui/test/useConversationSpeech.test.tsx`、`packages/ui/test/PetBubble.test.tsx`、`packages/ui/test/browser/petBubbleMarkdown.browser.test.tsx`、`packages/ui/test/browser/petLayout.browser.test.tsx`
- 相关 Note：[桌宠回复气泡改为单行最新摘要](../simplification/2026-12-18-pet-bubble-single-line.md)（单行胶囊、贴合内容与位置约束保留；本 Note 取代其中“20 字硬截断、不解析 Markdown”的部分）、[桌宠气泡贴近宠物并跟随最新回复](../bug-fix/2026-12-16-pet-bubble-follows-latest-reply.md)

## 决定

- `useConversationSpeech` 只发布当前消息的**最后一个 text part**（无 parts 的旧快照回退到 `message.text`）；工具调用 part 与前面步骤的过渡文本不进入气泡，streaming 与 final 使用同一投影。
- `toBubbleMarkdown` 把最新一段压成单行 Markdown 片段：代码围栏（含流式未闭合围栏）压成 `[代码]`，标题转加粗，列表/引用/表格折叠为单行，图片只留 alt，裸 URL 去掉；加粗、斜体、删除线、行内代码与链接语法原样保留。
- `PetBubble` 用 `react-markdown` + `remark-gfm` 渲染行内 Markdown，所有块级标签映射为 `span`/`strong`，不引入多行排版；气泡仍是不可交互预览（`aria-hidden`），链接只显示文本。
- 移除 `PET_BUBBLE_MAX_CHARS` 的 20 字硬截断。气泡宽度贴合内容、最大 `244px`；内容超宽时用 flex 末尾对齐裁剪开头、只露出最新回复的末尾，并通过布局测量在左侧显示 `…` 提示。单行胶囊、`max-width: 244px`、入口弧展开上移与贴边平移保持不变。
- IPC 只传当前最新 text part 的单行 Markdown 投影；同一 actor 的 200ms 节流仍按最新草稿覆盖，不在气泡里累积历史。

## 影响表面

- 桌宠气泡（`single` 浮层与 `office` 气泡共用 `PetBubble`）显示最新回复末尾一段，加粗/行内代码/删除线等按 Markdown 渲染；历史消息、工具调用与前一步过渡回复不进入气泡。
- 气泡高度保持单行；长回复被裁剪开头而不是截断末尾，左侧出现省略号。
- 不改变 `Speak` / `Speech` IPC 契约、main 的 `revision` 盖章、200ms 节流与 9s 停留。

## 移除内容

- 移除 `toBubbleText` 与 `PET_BUBBLE_MAX_CHARS` 的 20 字符截断及前导省略号拼接逻辑。
- 移除 `.pet-bubble` 的 `text-overflow: ellipsis` 右端省略方案（会截掉最新内容且无法保留 Markdown 合法性）。

## 重新引入条件

只有产品明确要求气泡展示多行 Markdown 正文，并重新评估透明置顶窗口的正文暴露与布局占用后，才恢复多行排版；仅调整字体、宽度或省略样式不触发恢复。不要重新在 Markdown 源码上做定长字符截断。

## 曾考虑的替代方案

- **保留 20 字尾截断，再把截出的片段交给 Markdown 渲染：** 舍弃。会切断 `**`、反引号和链接语法，产生未闭合标记或原样符号，截断点恰好落在格式中间时显示错误。
- **继续显示开头并只用 CSS 右端省略：** 舍弃。长回复流式时用户只看得到最早一段，违背“看最新回复”的既有要求。
- **把整段多行 Markdown 直接渲染进气泡：** 舍弃。会恢复用户刚否定的“大块多行气泡”，且透明置顶窗口不应承载正文阅读。
- **手写行内 Markdown 解析器：** 舍弃。复用仓库已有的 `react-markdown` + `remark-gfm`，自定义组件只负责把块级结构压平成单行。

## 后果与防回退

- 气泡正文来源只能是当前消息最后一个 text part；不要在气泡投影里重新拼接整条消息的所有 text part，否则工具步骤前的过渡回复会再次累积。
- 不要在发布前截断 Markdown 源码；超宽由 CSS/flex 末尾裁剪和左侧 `…` 收口，源文本保持可解析。
- 块级标签必须继续在 `PetBubble` 中映射为行内元素，不能恢复 `<p>`/`<ul>` 默认块级排版或 `max-height`/多行滚动。
- 左侧省略依赖 `ResizeObserver`/布局测量切换 `data-overflow`；不要改回固定 244px 宽或按字符数估算宽度。

## 验证

- `packages/ui/test/useConversationSpeech.test.tsx`：多步消息 `[text, tool, text]` 只发布最后一个 text part，工具输出不进入气泡，final 同样只取最后一段。
- `packages/ui/test/petSpeech.test.ts`：`toBubbleMarkdown` 覆盖代码围栏（含未闭合）、行内 Markdown 保留、链接/裸 URL、图片 alt、标题/列表/引用/表格压平与空文本。
- `packages/ui/test/PetBubble.test.tsx` 与 `packages/ui/test/browser/petBubbleMarkdown.browser.test.tsx`：真实渲染 `strong`/`code`/链接文本，不暴露原始语法；真实 Chromium 断言单行高度小于 40px、宽度不超过 244px、超宽时 `data-overflow=true`、显示左侧 `…` 且内容末尾与气泡右缘对齐。
- `packages/ui/test/usePetSpeechPublisher.test.tsx`：节流后发送保留行内 Markdown 的投影，空草稿不发送。
