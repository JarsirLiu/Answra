# Note：令牌守卫的薄荷前景色规则对齐与扩围

状态：已实施

## 问题

`AGENTS.md` 的规则是「`--mint` 只做面，不得用作图标、文字或描边前景色」，但 `scripts/design/check-tokens.mjs` 实现的是另一版：

- **规则比契约更宽**：正则把 `--mint-text`、`--mint-deep` 也算进违规，而 `--mint-text` 正是 `tokens.css` 里为可读文字定义的颜色，改动前全包已有 19 处在用。
- **会误伤合法的面**：`\b(?:color|…)` 能从 `background-color`、`accent-color` 里截出 `color:`。只要把范围扩到全包，所有薄荷实底与开关强调色都会被判违规。
- **范围靠手写清单**：只覆盖 `components/controls` + `components/floating-bar`，另加 7 个 `ACTION_CHROME_FILES` 白名单。新增面板文件不会自动纳入，守卫的覆盖范围取决于有没有人记得改脚本。

结果是：这条规则既没被完整执行，也不能直接扩围——先把规则和契约对齐，扩围才有意义。

## 涉及范围

- 守卫脚本：`scripts/design/check-tokens.mjs`。
- 规则对齐后暴露的 3 处真实违规：`packages/ui/src/components/panels/SourcesPanel.css`（2 处）、`packages/ui/src/components/panels/ReplyConversationPopover.css`（1 处）。
- 未修改：令牌定义、其它 CSS、TSX、尺寸字面量规则。
- 未做的部分：尺寸字面量扩到全包，见「曾考虑的替代方案」。

## 决定

### 1. 正则收敛到契约原文

只拦 `var(--mint)`，放行 `--mint-text`、`--mint-line` 等派生令牌。属性名精确匹配：`color`、`fill`、`stroke`、`border` 简写与四边、`border-color` 与四边。

`(?<![\w-])` 是不可省的一环：它阻止从 `background-color`、`accent-color` 里截出 `color`。没有它，「扩围」等于把所有薄荷实底判成违规。

### 2. 范围改为「全部组件 CSS」

删掉 `ACTION_CHROME_FILES` 白名单。薄荷只做面是全系统规则，不是「这 7 个文件」的规则；按目录判定后，新增面板自动纳入，不需要有人记得改脚本。

### 3. 修掉扩围后暴露的 3 处

- `SourcesPanel` 的两个图标 `color: var(--mint)` → `var(--mint-text)`。
- `ReplyConversationPopover` 的 source 活动项 `border-color: var(--mint)` → `var(--mint-line)`；同一组的 tool 活动项本来就用 `--mint-line`。

这 3 处不是「为了让门禁变绿」而改：它们确实违反契约，而且旁边的同类元素早就在用正确令牌。修完之后，守卫的规则与代码事实一致。

## 校准验证

守卫本身也要证明「咬得住、且不咬错」。用临时文件放了 11 条规则，跑完即删：

| 写法 | 期望 | 实测 |
| --- | --- | --- |
| `color` / `fill` / `stroke: var(--mint)` | 失败 | 命中（行 3、6、9） |
| `border-color` / `border-top-color: var(--mint)` | 失败 | 命中（行 12、15） |
| `border: 1px solid var(--mint)` | 失败 | 命中（行 18） |
| `background` / `background-color: var(--mint)` | 通过 | 放行 |
| `accent-color: var(--mint)` | 通过 | 放行 |
| `color: var(--mint-text)` / `border-color: var(--mint-line)` | 通过 | 放行 |

全包 `var(--mint)` 共 18 处：14 处做面、1 处 `accent-color`、3 处前景。扩围后失败数正好是 3，不多不少。

## 模块边界

- `scripts/design/check-tokens.mjs`：只做静态扫描，不修改源码。白名单只允许「有明确生命周期的例外」（当前仅未接入的 `panels/message-actions/` 变体），不用它表达「这次先不管」。
- 组件 CSS：只消费语义令牌。薄荷只做面；文字与图标用 `--mint-text`，描边用 `--mint-line`。
- `tokens.css`：薄荷系令牌的唯一定义处，不因为某个组件需要而新增别名。
- 不涉及：运行时行为、IPC、持久化、发布 Profile。

## 曾考虑的替代方案

- **保留 `--mint-text` 在违规集里**：舍弃。它与 `tokens.css` 的用途定义冲突，会误伤 19 处合法用法；规则应当描述契约，不是描述某次实现的顺手写法。
- **继续维护手写文件白名单**：舍弃。新增文件不会被纳入，等于守卫依赖记忆；白名单只应留给「尚未接入的变体」这类有明确生命周期的例外。
- **同时把尺寸字面量扩到全包**：本次不做，理由独立且需要产品决策。全包约 170 处尺寸字面量，而 `--space-*` 只有 4/8/12/16/24，面板实际用的是 3/5/6/10/14/26/46。扩围要么补一批刻度令牌，要么把视觉值挪到最近档位——后者会改变观感，必须实机验收。这不是机械替换，不能和规则对齐混在一笔。（刻度缺档已由 [间距刻度补半档与紧凑内边距分族](2026-12-07-space-scale-half-steps.md) 补上 2/6/10/14；守卫扩围仍未做。）
- **用 `\b` 代替 lookbehind**：舍弃。`\b` 允许从 `background-color` 里截出 `color`，正是这次要修的误伤。

## 后果与防回退

- 新增组件 CSS 若用 `var(--mint)` 做文字、图标或描边，`pnpm tokens:check` 直接失败并给出行号与替代令牌。
- 替代关系：文字与图标用 `--mint-text`，描边用 `--mint-line`；实底、进度、开关、滑杆、选中填充继续用 `--mint`。
- **尺寸字面量仍只守 controls 与 floating-bar**。这是已知的未收口边界，不要因为 `tokens:check` 通过就认为全包已守。刻度缺档已在 [间距刻度补半档与紧凑内边距分族](2026-12-07-space-scale-half-steps.md) 解决，守卫扩围仍未做。
- 白名单机制只剩 `panels/message-actions/` 一处（未接入变体），仍按原 Note 的约束处理。
- 视觉变化：来源图标与回复条 source 项的薄荷色调会比之前略深，因为它们改用为可读性定义的 `--mint-text` / `--mint-line`。

## 验证

- 校准文件 11 条规则：6 条前景全部命中、5 条面与派生令牌全部放行。
- `pnpm tokens:check`：通过。
- `pnpm verify`：通过。
- 需要实机确认：浅色/深色主题下，参考来源图标与回复条 source 活动项的薄荷色调是否仍清晰（这是本次唯一的视觉变化）。
