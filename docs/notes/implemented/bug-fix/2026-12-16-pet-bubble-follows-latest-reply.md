# Note：桌宠气泡贴近宠物并跟随最新回复

状态：已实施

## 问题

用户实测发现单桌宠回复时的文本气泡有两个问题：

1. **离宠物太远。** 气泡在独立浮层里固定在 `bottom: 192px`，而宠物窗口高 156px，气泡底边距宠物头顶 36px；视觉上像挂在浮层顶部，而不是宠物在说话。
2. **只看到回复开头。** `toBubbleText` 超长时保留**前** 140 个字符并在末尾加省略号，CSS 又用 `-webkit-line-clamp: 5` 只显示前 5 行。流式长回复时用户看到的是最早的一段，永远看不到最新一行。

## 涉及范围

- 代码：`packages/ui/src/pet/speech.ts`、`packages/ui/src/pet/PetBubble.tsx`、`packages/ui/src/pet/PetOverlay.css`
- 测试：`packages/ui/test/petSpeech.test.ts`、`packages/ui/test/usePetSpeechPublisher.test.tsx`、`packages/ui/test/browser/petLayout.browser.test.tsx`
- 文档：本 Note、[桌宠领域分层与办公室场景](../../proposed/architecture/2026-12-14-pet-domain-boundaries-and-office.md)、[桌面形象与工作状态桌宠](../../../roadmap/items/RM-0007-desktop-pet-state-avatar.md)
- 不变：`Speak` / `Speech` IPC 契约、200ms 节流、9s 停留、main 的窗口尺寸与命中策略。

## 根因

- 气泡位置是浮层坐标里的固定值，只按入口弧展开状态让位；入口弧收起时没有把气泡拉回宠物头顶。
- 气泡是 `<p>` 元素，没有清零浏览器默认的 `margin-block`；绝对定位下 `margin-bottom` 仍参与偏移，实机/浏览器实测又额外上移 10px（`offsetBottom + margin` 才是视觉底边）。
- 文本投影的方向与“预览最新内容”相反：截断保留开头；CSS 行数钳制又再次只显示开头，滚动位置没有任何消费者。

## 决定

1. **位置：** 入口弧收起时气泡 `bottom: 164px`（宠物窗口 156px + 8px 间距）；入口弧展开时回到 `192px` 避让，水平贴边仍由 `contentShiftX` 平移。浮层尺寸不变。
2. **截断方向：** `toBubbleText` 超长时保留**末尾** `max` 个字符，前面加 `…`。气泡仍是预览，不把完整回复塞进透明窗口，但保证内容是回复的最新一段。
3. **跟随底部：** `PetBubble` 改为可程序化滚动的容器，移除 `-webkit-line-clamp`；每次文本变化后 `scrollTop = scrollHeight`，显示最后几行。
4. 气泡来源、语气、revision 与 9s 生命周期都不变。

## 修复

- `speech.ts`：超长分支从 `slice(0, max) + "…"` 改为 `"…" + slice(-max)`，并保留代理对安全。
- `PetBubble.tsx`：加 `useRef` + `useLayoutEffect`，文本更新后把滚动位置贴到底部。
- `PetOverlay.css`：气泡默认 `bottom: 164px`，入口弧展开时 `bottom: 192px`；`margin: 0` 清掉 `<p>` 的 UA 默认外边距；删除 `display: -webkit-box` / `-webkit-line-clamp`，由 `overflow: hidden` + 程序化滚动收口。

## 曾考虑的替代方案

- **只把气泡下移，仍保留开头截断：** 舍弃。位置问题解决了，但用户仍看不到最新回复，核心问题还在。
- **把完整回复传给气泡并让它滚动：** 舍弃。IPC 体积随流式增长，透明置顶窗口也会暴露更多模型正文；气泡定位是预览，不需要完整正文。
- **让用户手动滚动气泡：** 舍弃。气泡不参与命中，浮层在 `single` 下是点击穿透的；桌宠气泡不是阅读器。
- **把入口弧移到宠物侧面，给气泡腾出贴近空间：** 舍弃。会改动入口布局、命中矩形与漂浮状态机，超出本次反馈范围；当前用“展开时上移 28px”避让。
- **增大气泡显示区域：** 舍弃。窗口顶部空间有限，且用户要的是看到底部而不是看到更多开头。

## 后果与防回退

- 长回复只显示最后约 140 字（以 `…` 提示前面省略），完整正文仍在面板；这符合“气泡是预览”的原约定。
- 入口弧展开时气泡仍会上移 28px，这是确定性的避让布局，不是随机漂移。
- 气泡不再用 CSS 行数钳制；后续若恢复 `-webkit-line-clamp`，会把程序化滚动变成无效样式，必须同时保留 `overflow` 与 `scrollTop` 跟随。
- P0 Note 中“气泡只允许本地静态文案”的隐私约束与阶段③“展示模型回复预览”的冲突仍然存在。本轮只修展示方式，不改变文本来源；是否允许模型正文进入透明窗口仍需单独的产品决策。

## 验证

- `packages/ui/test/petSpeech.test.ts`：覆盖保留末尾、前导省略号、代理对不切断、空文本与默认 140 字上限。
- `packages/ui/test/usePetSpeechPublisher.test.tsx`：超长回复发送的草稿是末尾预览。
- `packages/ui/test/browser/petLayout.browser.test.tsx`：真实 Chromium 断言收起入口时气泡底边为 `innerHeight - 164`、展开时让出入口弧；长文本 `scrollHeight > clientHeight`、`scrollTop + clientHeight === scrollHeight`。该断言同时覆盖 `<p>` 默认外边距回归，缺少 `margin: 0` 时会差 10px 失败。
- `pnpm verify` 全绿。

后续变更（2026-12-18）：气泡改为单行最新摘要（20 字、贴合内容的胶囊、无滚动），见 [桌宠回复气泡改为单行最新摘要](../simplification/2026-12-18-pet-bubble-single-line.md)。上面关于多行滚动与 140 字预览的断言已被该变更取代；位置与 `margin: 0` 约束继续有效。
