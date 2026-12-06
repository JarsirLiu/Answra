# Note：UI 可访问性的 axe 机检层

状态：已实施

## 问题

L1（jsdom）能验证角色与名称「在用例恰好查询的那个元素上成立」，但它不是规则集：一个 `IconButton` 少了 `aria-label`、一个 `role="menu"` 挂在不可聚焦的 `div` 上、两个元素共用同一个 `id`，只要没有用例恰好用 `getByRole` 去找它，就一路绿灯到用户手里。

L2（浏览器几何）解决的是「排得下吗」，不解决「读屏软件能不能用」。两者都是渲染后才成立的事实，但归属不同规则集，混在一层会互相稀释。

现状是：可访问性完全依赖人工检查，既没有统一规则集，也没有任何提交前门禁。这与 `docs/notes/proposed/architecture/2026-12-06-ui-test-strategy-layers.md` 里为 L4 定义的职责一致，属于该分层策略的 P3 阶段。

## 涉及范围

- 新增夹具：`packages/ui/test/browser/a11y.ts`（扫描与结果格式化）、`packages/ui/test/browser/a11y.browser.test.tsx`（4 个用例）。
- 夹具重构：`packages/ui/test/browser/harness.ts` → `harness.tsx`，`renderShell` 与 `openSettingsPanel` 上提为共用入口。原因是第二个消费者（可访问性夹具）出现了；两个文件各写一份「等字体就绪」的等待逻辑迟早会分叉。
- 依赖：`packages/ui` 增加 devDependency `axe-core`，精确版本 `4.14.1`。
- 未修改：任何生产组件、IPC、持久化、发布 Profile。本次没有发现需要修的违规。
- 未做的部分：L3 截图基线（P2）、Electron 真窗口（P4）、静态护栏收口（P5）。

## 决定

### 只跑 WCAG A/AA 标签，不跑 best-practice

`runOnly` 用 `wcag2a`、`wcag2aa`、`wcag21a`、`wcag21aa`、`wcag22a`、`wcag22aa` 六个标签。best-practice 规则集里包含 `region`、`landmark-one-main`、`page-has-heading-one`，它们描述的是「一个完整页面」；这里渲染的是悬浮窗里的一段 DOM，用它们判定只会得到结构上必然的矛盾结论，然后只能靠豁免名单消音。按标签收窄范围，比开全局再逐条关掉更诚实。

### 扫描 `document.body`，而不是 `.overlay-root`

菜单与 tooltip 挂在宿主 `body` 上，只扫 `.overlay-root` 会漏掉它们。

以 `body` 为范围还顺手消掉了一批豁免：`html-has-lang`、`document-title` 这类描述 `<html>` 的规则因为目标不在范围内，自然落在 `inapplicable`。这是「让规则不适用」，不是「把规则关掉」。

### 停用 `color-contrast`

外壳与面板的背景都是半透明的（`styles/base.css`、`PanelShell.css` 里写作 `transparent`），有效背景是用户桌面，不是一个常量。

实测同一条用例连续运行，同一条规则会在两种结论之间变化：一次给出 `color-contrast (serious)` 命中 `.panel-tab` 两项与 `h2`，另一次落在 `incomplete`。给夹具钉一个固定底色能让它「稳定」，但那是把「对比度随壁纸变化」这个产品事实从测试里抹掉，换来的绿灯与真实使用场景无关。

因此本层显式停用该规则，对比度留给实机验收与后续真窗口层。这是一个已知缺口，不是通过。

### `incomplete` 与 `violations` 一样失败

只看 `violations` 时，规则退化成「无法判定」会让门禁静默放行——上面的 `color-contrast` 正是这个形态。所以断言分两步：违规必须为空，`incomplete` 也必须为空。

将来出现 `incomplete` 时，正确做法是判断它属于「引擎无法判定」还是「夹具缺条件」；前者就明确停用该规则并在本 Note 补理由，后者就补夹具条件。放宽断言不是选项。

### 仪器自检

一条用例刻意植入 `<img>` 且不带 `alt`，断言 `image-alt` 必须被抓到。

理由是：`runOnly` 标签写错、axe 没加载、扫描上下文写错，都会表现成「零违规」——和真正的干净无法区分。没有这条自检，一个永远返回空数组的扫描器和一门有效的门禁长得一模一样。

### 依赖精确版本

`axe-core` 固定为 `4.14.1`，不加 `^`。规则集与规则标签会随小版本变化，门禁不应引入随机的规则漂移；升级时应当是一次显式动作，而不是某次 `pnpm install` 的副作用。

## 测试范围

四个用例覆盖三个稳定入口状态与仪器自检：

1. 植入违规被检出（自检）。
2. 收起态无违规、无无法判定项。
3. 打开设置面板后同理。
4. 打开模式菜单后同理。

负向验证：

| 故意改动 | 预期 | 实际 |
| --- | --- | --- |
| 设置按钮的 `aria-label` 改成空串 | `button-name` 失败 | 失败：`button-name (critical): Buttons must have discernible text → ["button[aria-label=\"\"]"]` |
| 保留 `color-contrast` 并连续运行 | 结论应稳定 | 一次 `violation`（3 个节点），一次 `incomplete`；证明该规则在透明层上不可判定 |

稳定性：停用对比度规则后，同一文件连续运行 3 次，每次 4/4 通过。

## 曾考虑的替代方案

- **只靠 RTL 的 `getByRole`**：舍弃。角色断言只在用例恰好查询该元素时生效，不是规则集，覆盖范围由用例写成什么样决定。
- **`jest-axe`**：舍弃。它只是把 `axe.run` 包成 matcher，规则集、范围与豁免仍需自己定义；多一层包装并不会让判定更严格，反而把「怎么选规则」藏进 matcher 默认值里。
- **全量规则（含 best-practice）**：舍弃。会引入 `region`、`landmark-one-main`、`page-has-heading-one` 这类整页规则，只能靠豁免名单消音；豁免名单一旦长起来，就没人再看它。
- **钉白色底保留 `color-contrast`**：舍弃。测试会在一个产品里不存在的背景下判定通过或失败，两种结论都没有意义。
- **扫描 `.overlay-root`**：舍弃。会漏掉挂在 `body` 上的浮层。
- **每个组件单独扫描**：舍弃。成本高，且离真实组合状态远；三个整体状态已经覆盖用户实际能打开的入口。

## 后果与防回退

- 新增 UI 引入可访问性违规时，`pnpm test` 直接失败，失败信息带规则 id、影响等级、说明与命中选择器，不需要再跑一次调试。
- 对比度不在机检范围。这是明确缺口：不要为了让门禁好看而把它加回来，也不要因为「跑绿了」就认为对比度没问题。
- 出现新的 `incomplete` 时，先归因再决定；不要放宽断言，也不要把它当通过。
- 升级 `axe-core` 是显式变更：升级后重跑并检查规则集变化（尤其 WCAG 2.2 的 `target-size` 一类新规则），在提交里说明结论。
- 尚未扫描的界面：会话消息流、消息操作菜单、预览层。它们属于同一层的可扩展范围，不在本次「已完成」里。
- 浏览器 project 的用例数仍需克制：可访问性用例比 jsdom 慢一个量级，新增前先确认它确实需要真实渲染。

## 验证

- `pnpm --filter @answra/ui test:layout`：9 个用例通过（5 个排版 + 4 个可访问性）。
- 同一文件连续运行 3 次：每次 4/4。
- 两条负向验证按预期失败，见「测试范围」表。
- `pnpm verify`：lint、typecheck、db:check、全量测试、profiles、architecture、tokens 全通过。
- 本机渲染引擎：系统 Edge 158.0.4370.61，headless。
