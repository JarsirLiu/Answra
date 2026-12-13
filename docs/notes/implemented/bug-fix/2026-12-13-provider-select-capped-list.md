# Note：供应商下拉限定 5 行并在内部滚动

状态：已实施

## 问题

设置 →「模型」的供应商下拉展开后，选项列表随着厂商数量无限加长：列表把设置面板的滚动高度撑大，打开下拉的同时整块内容被顶走，超出面板底部的选项直接被裁掉、滚不到。用户要求下拉不能把界面往上顶，必须能在列表内部上下滑动选择，且所有供应商下拉（模型 / TTS / ASR）表现一致；同时列表不能占掉半屏，页面不能被下拉拉高。

截图中的 10 个厂商只是当时目录长度；继续新增厂商时列表只会更长，属于结构性缺陷，不是单个面板的尺寸问题。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/controls/Select.tsx`：菜单高度收口到 5 行、超出自滚；打开时按触发器位置决定向下/向上展开；聚焦当前项不再滚动外层容器。
  - `packages/ui/src/components/controls/Select.css`：菜单保持 `position: absolute`，补 `overflow-y: auto` 与 `is-up` 向上展开分支。
  - `packages/ui/test/controlsContract.test.tsx`：锁定菜单留在控件 DOM 内、高度上限与向上展开。
  - `packages/ui/test/browser/selectMenuLayout.browser.test.tsx`：真实 Chromium 下验证打开不滚动外层容器、菜单内部可滚、贴底向上展开。
- UI/进程/协议/持久化表面：只改渲染层下拉行为；不改 IPC、模型配置、Key 读取或远程协议。
- 相关 Note：[桌面供应商切换复用已保存配置](../feature/2026-12-13-desktop-saved-provider-activation.md)。

## 根因

`Select` 的菜单用 `position: absolute` 留在 `.select` 内部，而设置页挂在 `overflow-y: auto` 的 `.settings-panel` 下、外层 `.content-panel` 又是 `overflow: hidden`：

1. 菜单自身没有 `max-height`，高度随选项数增长，超过面板底部的部分被内容面板裁掉，没有可供滚动的容器。
2. 菜单仍计入最近滚动容器的可滚动区域，绝对定位的展开高度会把面板滚到下拉底部附近；打开时又对选中项调用 `focus()` 且没有 `preventScroll`，聚焦进一步把面板内容整体上移。
3. 第一次修复曾把菜单 portal 到 `document.body`，虽然解决裁切，却让菜单脱离表单上下文：`.select-option` 依赖 `font: inherit` 跟随设置表单的 `--font-sm`，portal 后回落到浏览器默认 16px，选项文字突然变大，与触发器/面板不一致。

## 修复

- 菜单留在 `.select` 内，继续继承表单字体与字号；不为了浮层定位把控件移出上下文。
- 高度上限固定为 5 行（160px），可用空间更小时取更小值；超出的选项由菜单 `overflow-y: auto` 内部滚动。
- 下方空间不足约 4 行时改用 `is-up` 从触发器上沿向上展开，避免列表被面板底部裁掉。
- 打开时用 `focus({ preventScroll: true })` 聚焦当前项，再按需只调整菜单自身的 `scrollTop`，不移动设置页。
- 关闭、选择、Tab 收起时同时清空高度状态，下次打开重新按当前位置计算。

所有使用 `Select` 的下拉（模型供应商、推理强度、TTS/ASR 供应商）自动获得同一行为，不新增第二套菜单实现。

## 决定

下拉的高度与滚动由 `Select` 原语唯一持有：菜单留在控件内部以保留字体/字号继承，只对「最多几行、超出怎么滚、什么时候向上展开」负责。设置页、回复窗及其它容器不为某个下拉单独处理高度或滚动；新增厂商只增加菜单内部滚动内容。

## 曾考虑的替代方案

- **只给菜单加 `max-height` + `overflow-y: auto`，其余不动：** 只解决「无限加长」，仍然会把面板内容顶走——`focus()` 会滚动最近的滚动容器；因此必须同时加 `preventScroll` 并限制展开方向。
- **把菜单 portal 到 `document.body` 用视口坐标定位：** 舍弃。菜单依赖 `font: inherit` 继承表单字号，portal 后回落到浏览器默认字号（本次实测选项明显变大），还会额外引入定位跟随与「内部点击」判定；5 行高、贴底翻转后菜单已经能留在面板内，不需要这层复杂度。
- **上限保留 10 行（约 320px）：** 舍弃。设置面板固定 560px 高，10 行下拉会占掉半屏，视觉上像整页被拉高；5 行足够辨认当前选中项，其余靠滚动。
- **原生 `<select>`：** 舍弃。展开层由 Chromium/OS 绘制，不消费 `--panel` / `--hover` / 品牌色，与本产品的自绘菜单分叉（同 `Select` 头部注释的既有决定）。

## 后果与防回退

- 菜单必须留在 `.select` 内部：`font: inherit` 是它跟随表单字号的唯一来源。若未来确实需要 portal，必须先给菜单写独立的字体/字号契约，不能直接搬家。
- 打开下拉不得滚动外层容器：聚焦选项必须保留 `preventScroll: true`，需要可见时只调整菜单自身的 `scrollTop`。
- 高度上限由 `MENU_MAX_HEIGHT` 唯一持有；新增厂商不需要也不应该改任何布局。
- 向上展开只改变锚定边（`is-up` 用 `bottom`），不引入第二套菜单结构或第二份高度计算。

## 验证

- `packages/ui/test/controlsContract.test.tsx`：
  - 20 项长列表仍在 `.select` 内，`max-height` 为 160px（5 行），所有选项仍可访问；
  - 触发器贴近视口底部时菜单带 `is-up` 向上展开；
  - 既有键盘导航、Escape 关闭、外部点击关闭、Tab 关闭用例全部保留通过。
- `packages/ui/test/browser/selectMenuLayout.browser.test.tsx`（真实 Chromium）：
  - 打开长列表后外层滚动容器 `scrollTop` 不变；
  - 菜单仍在控件容器内（字体继承不丢失），且 `scrollHeight > clientHeight`（可内部滚动）；
  - 贴底触发器向上展开，菜单不越出视口。
- `pnpm --filter @answra/ui test`：89 个测试文件、584 个用例通过（含布局 project）。
- 实机（Electron）确认：打开供应商列表时设置页不位移、选项字号与触发器一致、列表最多 5 行、可用滚轮在列表内滑动、贴底时向上展开；TTS/ASR 的供应商下拉同样表现。
