# Note：`/skills` 面板切换选中项时整体弹上弹下

状态：已实施

## 问题

CLI 的 `/skills` 面板里，选中不同 skill 时整个面板会向上或向下跳动一行到几行：

- 描述较短的 skill，详情只占 1 行；
- 描述较长的 skill（如内置 `browser-skill`），详情占 3 行；
- 列表可滚动时，`↑ N more…` / `↓ N more…` 标记还会在滚动到顶/底时出现或消失。

面板高度因此随选中项变化，而面板位于固定高度的 frame 底部（transcript 在上、状态行在下），高度一变，顶部横线与整个内容就上下移动。

## 涉及范围

- `apps/cli/src/tui/panels/SkillsPanel.tsx`：详情区定高、滚动标记占位。
- `apps/cli/src/tui/commands/paletteLayout.ts`：新增按显示宽度硬折行的 `wrapToLines`。
- 测试：`apps/cli/test/tui/panels/skillsPanel.test.tsx`、`apps/cli/test/tui/commands/paletteLayout.test.ts`。
- 不改 skill 扫描、排序、覆盖规则，也不改 transcript 里的 Skill 卡片。

## 根因

1. 详情描述先按 `contentColumns * DETAIL_DESCRIPTION_LINES` 的显示宽度截断，再交给 Ink `wrap="wrap"` 自动换行。自动换行按词边界，中英混排（如 `Chrome/Edge`）会被整词推到下一行，实际折出 3 行；短描述又只有 1 行。详情区没有固定行高。
2. `Text` 的换行结果由 Ink 按容器宽度决定，调用方无法保证行数。
3. 滚动标记 `above > 0` / `below > 0` 才渲染，滚动到边界时少一行。

## 修复

### 1. 详情描述固定两行

`paletteLayout.ts` 新增 `wrapToLines(text, width, lineCount)`：按显示宽度（`string-width`，含宽字符）硬折行，固定返回 `lineCount` 行；不足补空串，超出行数限制的末尾内容用 `…` 收尾。`SkillDetail` 用它生成两行描述，再用 `\n` 放进单个 `Text wrap="truncate"`（Ink 按行截断，行数不随文本变化）。空串行渲染为空格行，避免 Ink 把空文本测成 0 行。

这样详情块固定为：1 行标题 + 2 行描述 + 1 行目录（另有 1 行 `marginTop`），任何选中项都不再改变面板高度。

### 2. 滚动标记始终占位

列表可滚动（`rows.length > visibleRowCount`）时，上下标记两行始终渲染；没有更多内容的一侧渲染空格行。滚动到顶/底不再少一行。

## 决定

- 详情摘要固定两行：行数、截断口径都由调用方决定，不交给 Ink 自动换行决定面板高度。
- 列表可滚动时上下标记行始终占位；不可滚动时不渲染标记，保持紧凑。
- 折行与省略号复用显示宽度口径（`string-width`），与列表行的 `truncateToWidth` 一致。
- 该规则只作用于 `/skills` 面板；其他面板的高度抖动问题若出现，复用 `wrapToLines` 修，不在 `PanelFrame` 统一写死高度。

## 曾考虑的替代方案

- **把描述也截成 1 行：** 舍弃。信息量太薄，用户无法判断 skill 是否相关；两行是原设计的摘要量。
- **固定整个面板高度（给 `PanelFrame` 加 height）：** 舍弃。面板高度还要适配加载中、错误、空目录等状态，统一写死需要引入新的高度预算，改动面大于本次缺陷。
- **保留 `wrap="wrap"` 但按 `contentColumns * 2` 截断并补空行到 3 行：** 舍弃。仍是把「字符数」当「显示宽度」，宽字符和词边界会让行数超出 3 行；`wrapToLines` 直接按列宽折行才是正确口径。
- **滚动标记改成在列表区顶部/底部的固定子容器里绘制：** 舍弃。当前 Ink 布局里加一个固定高度容器与两行空格占位等效，后者更直白。

## 后果与防回退

- 切换选中项、滚动列表时面板高度保持不变；长描述在第二行以 `…` 收尾。
- 详情区不再出现 3 行描述，完整描述仍由 transcript 的 Skill 卡片查看。
- `wrapToLines` 是纯函数，后续其他需要定高摘要的面板可复用，不要再各自用 `truncateToWidth(text, width * lines)` 估算行数。
- 回归保护：
  - `skillsPanel.test.tsx`：短/长描述切换时整帧行数相等，详情标题与目录之间恰好 2 行；16 个 skill 连续滚动 15 次，每帧行数不变。
  - `paletteLayout.test.ts`：硬折行、宽字符、定高补齐与末行省略号的行为。

## 验证

- `pnpm --filter @answra/cli exec vitest run test/tui/panels/skillsPanel.test.tsx test/tui/commands/paletteLayout.test.ts`：2 个文件、7 个用例通过。
- `pnpm --filter @answra/cli typecheck`、`biome check`：通过。
- 面板实际视觉高度由上面的整帧行数断言覆盖；Ink 测试环境固定 100 列、24 行，真实终端仅列宽不同，折行仍被 `wrapToLines` 钳制成两行。
