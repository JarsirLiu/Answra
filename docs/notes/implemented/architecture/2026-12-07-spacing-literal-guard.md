# Note：间距字面量守卫扩到全包与封闭豁免标签

状态：已实施

## 问题

`scripts/design/check-tokens.mjs` 的尺寸规则只覆盖 `components/controls` 与 `components/floating-bar`，且把 `font-size / height / min-height / padding / gap` 混在一条正则里。这带来三个后果：

- 面板、聊天、面试、工具卡片的间距写什么都拦不住；上一轮把间距令牌补到半档之后，这些文件仍可以随手写 `padding: 13px`。
- 一条正则混着两类语义，想扩到全包就必须同时给 `height` 与 `font-size` 定规则，而控件高度与字号尺度是另外两个尚未定案的问题。
- 存量里确实有一批不该改成令牌的值：行内代码的 `padding: 3px 5px`、图标与文案之间的 `gap: 7px`、markdown 段落的 `margin: 9px`。守卫如果只会报错、不区分这些，扩围的结果就是逼人把光学值改成刻度值，观感变差。

## 涉及范围

- 守卫脚本：`scripts/design/check-tokens.mjs`。
- 组件 CSS：47 条存量间距声明加豁免标签；23 条声明、28 个值迁移到令牌（margin 与上一轮混合声明里剩下的 on-grid 值）。
- 未修改：`height` / `font-size` 的守卫范围、任何数值、组件行为、IPC、持久化、发布 Profile。
- 不计入：`components/panels/message-actions/`（隔离变体，守卫本来就跳过）。

## 决定

### 1. 间距规则与控件尺寸规则分家

- 新增 `SPACING_LITERAL`：`gap / row-gap / column-gap / padding / padding-* / margin / margin-*` 不允许出现 px 字面量，覆盖 `packages/ui/src` 下除 `tokens.css` 与隔离变体外的全部 CSS。
- `CONTROL_SIZE_LITERAL` 收窄为 `font-size / height / min-height`，仍只作用于 `components/controls` 与 `components/floating-bar`。

分家的理由：两条规则回答不同问题。间距问「这个留白是不是刻度」，控件尺寸问「这个控件是不是四档之一」。合并后既没法单独扩围，也没法单独豁免。

`calc()` 里的 px 同样会被拦（`calc(var(--space-2) + 3px)` 命中），因为那正是绕过令牌最常见的写法。

### 2. 豁免必须写类别，类别是封闭集合

存量用行内注释 `/* space-exempt: <类别> */` 标注，守卫只接受五个类别：

| 类别 | 含义 | 本次用量 |
| --- | --- | --- |
| `chip` | 紧凑控件与行内元素的内边距 | 7 |
| `border` | 扣除 1px 描边后与外沿栅格对齐（7 = 8 − 1） | 6 |
| `optical` | 两档之间的光学值，改到最近档明显变挤或变散 | 24 |
| `content` | markdown 等内容排版节奏，属内容尺度 | 5 |
| `geometry` | 固定占位与避让尺寸，不是间距 | 5 |

不接受自由文本。理由：47 条自由文本会退化成同义反复，读不出信息也审不出问题；封闭集合强制作者回答「这是哪一类例外」，而且类别可以统计、可以随实现收敛。

### 3. 守卫只拦新增，不追存量

47 条存量标签是这次一次性补的资产，不是规范认可的值。后续每消除一处（例如把紧凑内边距收成语义令牌），标签数量应当下降。守卫的意义在于：下一次写 `padding: 13px` 会在提交前失败并被告知去哪看规则。

### 4. `height` 与 `font-size` 本轮不扩围

控件高度的问题不是「有没有令牌」，而是令牌本身没被用（`--control-h-*` 全仓只被引用 14 次，手写的 20/24/28/30/36 才是主体）。字号则有一半在刻度之外（11.5 / 12.5 / 13.5）。两者都需要先定档位，再谈守卫，否则只会产出第二个 47 条豁免。

## 校准验证

临时文件放了 9 条规则，跑完即删：

| 写法 | 期望 | 实测 |
| --- | --- | --- |
| `padding: 13px` | 失败 | 命中 |
| `gap: 5px` | 失败 | 命中 |
| `margin: 4px`（值在刻度上） | 失败 | 命中——规则要求用令牌，不是要求对齐刻度 |
| `padding: 5px; /* space-exempt: chip */` | 通过 | 放行 |
| `padding: 5px; /* space-exempt: because-it-looks-nice */` | 失败（类别非法） | 命中，报「只接受 chip / border / optical / content / geometry」 |
| `padding: var(--space-1)` | 通过 | 放行 |
| `padding: 7px; /* space-exempt: optical */` | 通过 | 放行 |
| `font-size: 13px`（面板内） | 通过 | 放行——本轮明确不管 |
| `padding: calc(var(--space-2) + 3px)` | 失败 | 命中 |

## 模块边界

- `scripts/design/check-tokens.mjs`：只做静态扫描，不改源码。它不判断间距「应该」是多少，只判断有没有走令牌或有没有声明例外类别。
- 组件 CSS：结构性间距用 `--space-*`；紧凑内边距、光学值、内容节奏、固定占位四类例外显式标注。
- 豁免类别与令牌定义分居两处：类别在脚本里，令牌在 `tokens.css` 里。新增类别必须同时改守卫与本文，避免出现「脚本认、文档不认」的第三类。
- 不涉及：运行时行为、IPC、持久化、发布 Profile。

## 曾考虑的替代方案

- **基线文件（suppressions.json）**：舍弃。ESLint / Ruff 的 suppressions 适合规则数量大、存量成千上万的场景；这里只有 47 条，且每条都有明确语义，写在声明旁边比留在单独文件的计数里更可读、更难悄悄增长。
- **按文件白名单**：舍弃，正是上一轮 Mint 规则修掉的做法。新增文件不会被纳入，覆盖范围取决于有没有人记得改脚本。
- **自由文本理由**：舍弃。无法校验，也无法统计；47 条自由文本里必然出现大量「视觉需要」这类无信息量的句子。
- **同时把 `height` / `font-size` 扩到全包**：舍弃，理由见决定 4。
- **在 `packages/ui/test/guards/` 里再写一份守卫**：舍弃。令牌规则已经在 `tokens:check` 里跑，复制到测试里会出现两套判定，改一处漏一处。

## 后果与防回退

- 新增或修改间距声明时，`pnpm tokens:check` 会直接失败并给出行号；改用 `--space-*` 或补一个带类别的豁免。
- 豁免类别拼错、或用自由文本，同样会失败——这一条与「漏写令牌」同等重要，否则标签形同虚设。
- 47 条豁免是存量清单，**不是**可照抄的模板。新增豁免前先确认：这个值真的落在两档之间，还是只是没查令牌。
- 守卫通过不代表布局正确：`--space-*` 只能保证取值来自刻度，不能保证用对了刻度。排版结论仍归浏览器层。
- 本轮未覆盖：`height`、`font-size`、`border-width`、`border-radius` 的字面量。

## 验证

- 校准 9 条规则：4 条违规全部命中，5 条合法写法全部放行。
- `pnpm tokens:check`：通过（47 条豁免全部带回合法类别）。
- `pnpm lint`：通过。
- `pnpm verify`：通过。
- 视觉：本次不改任何数值，只有注释与等值替换。
