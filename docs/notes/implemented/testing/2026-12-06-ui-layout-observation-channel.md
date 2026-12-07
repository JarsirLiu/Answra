# Note：UI 排版缺陷的浏览器观测通道

状态：已实施

## 问题

`@answra/ui` 原有 511 个用例全部运行在 jsdom 里，而 jsdom 没有排版引擎。这导致一类反复出现的缺陷无法被任何自动化手段发现，只能靠人肉在 Windows 实机上观察。

最近四天内与 UI 直接相关的四份缺陷 Note 中，三份属于同一类：

- `docs/notes/implemented/bug-fix/2026-12-04-conversation-composer-three-row-height.md`：输入框起步高度、逐行撑高与三行封顶。
- `docs/notes/implemented/bug-fix/2026-12-06-markdown-table-horizontal-overflow.md`：表格横向溢出。
- `docs/notes/implemented/bug-fix/2026-12-06-native-select-dropdown-mismatch.md`：展开层由系统绘制，与面板不是同一套 UI。

其中最后一份 Note 自己写明了机制：「原测试用 `fireEvent.change(select)` 直接改值，绕过了展开层，因此『展开后像系统控件』的问题不会被测试发现。」这不是测试写得不用心，而是测试环境在结构上无法观测渲染结果。

具体成因三条：

1. jsdom 没有排版引擎，`offsetWidth` / `offsetHeight` 恒为 0。
2. `packages/ui/test/setup.ts` 把 `ResizeObserver` 替换成空实现，`window.answra.fitContent` 只是 `vi.fn()`。
3. 外壳尺寸的真实来源是 `hooks/useFitContent.ts` 测量 `.overlay-root` 后经 IPC 上报主进程调整窗口。这条链路在 jsdom 里从未被执行过。

结果是：导航与面板布局用例只能断言 `is-menu-in-flow`、`is-menu-open` 这类类名标志来代替几何结论。类名随实现变化，但它承载的契约是「窗口该多高、菜单会不会被切掉」，这两件事没有任何用例真正验证过。

## 涉及范围

- 测试配置：`packages/ui/vitest.config.ts` 改为双 project；新增 `packages/ui/vitest.layout.config.ts` 与 `packages/ui/vitest.shared.ts`。
- 新增夹具：`packages/ui/test/browser/setup.ts`、`harness.tsx`、`shellLayout.browser.test.tsx`、`textResponseLayout.browser.test.tsx`、`composerLayout.browser.test.tsx`。
- 工程入口：`packages/ui/package.json` 增加 `test:layout` 与测试依赖；`.github/workflows/ci.yml` 增加浏览器准备。
- 结构守卫：`packages/ui/test/guards/uiPrimitiveUsage.test.ts` 增加窗口尺寸唯一写者断言。
- 类型边界：`packages/ui/tsconfig.json` 不再包含两个 Vitest 配置文件，显式声明 `@types/node`。
- 未修改：组件 API、生产运行时行为、IPC 载荷、持久化、发布 Profile。
- 未做的部分：像素截图基线与 Electron 端到端，属于后续阶段；axe 扫描另见 L4 的实施 Note。

## 决定

### 双 project，jsdom 与真实浏览器各管一段

- `unit`：保留全部既有用例，跑 jsdom，负责状态、事件、ARIA 与键盘行为。
- `layout`：只跑 `test/browser/**/*.browser.test.tsx`，跑在真实 Chromium 里，负责排版与几何。
- 两个 project 使用**独立的 setup**。浏览器夹具不能复用 `test/setup.ts`，因为那份 setup 把 `ResizeObserver` 与 `fitContent` 换成了空实现，恰好屏蔽掉要观测的对象。

### 浏览器配置单独成文件

`vitest.layout.config.ts` 由 `vitest.config.ts` 以路径引用，而不是内联成对象。原因是类型污染：`vitest/config` 会经 `vitest/browser` 载入 `@vitest/browser/jest-dom.d.ts`，该文件把 `toHaveTextContent` 声明为 `string | number`，与 `@testing-library/jest-dom` 的 `string | RegExp` 落在同一个 `Assertion` 接口上。只要浏览器 provider 进入单元测试的类型程序，所有用正则断言的 jest-dom 用例都会编译失败。

代价是两个配置文件不进入 `tsc` 的 include，只由 Vite 在运行时加载。这是有意的取舍：它们的正确性由每次 `pnpm test` 的实际执行验证，而 `src/` 与 `test/` 仍保持完整类型检查。

### 渲染引擎：Windows 用系统 Edge，其余用自带 Chromium

Windows 自带 Edge，零下载即可驱动真实 Chromium 内核，因此 Windows 默认 `channel: "msedge"`。其他平台走 Playwright 自带 Chromium，需要先执行 `pnpm exec playwright install chromium`。

配置刻意不 import `node:fs` 去探测 Edge 是否存在：架构检查禁止 `packages/` 引用 Node 内置模块，测试配置也不例外。是否使用自带 Chromium 由调用方通过 `ANSWRA_LAYOUT_BROWSER_CHANNEL=bundled` 声明，CI 在缺少 Edge 时会安装 Chromium 并设置该变量。

选择 Edge 而不是固定版本 Chromium 的前提是：所有断言都是关系型，不依赖浏览器小版本。

### 七个关系型不变量

只断言元素之间的关系，不断言绝对像素，换字体、换 DPI、换浏览器小版本都不应失效：

1. 收起态外壳无横向溢出。
2. 收起态 `fitContent` 上报的宽高等于外壳实际 `offsetWidth` / `offsetHeight`。
3. 打开面板后上报高度随外壳真实高度更新。
4. 面板已开时展开模式菜单：外壳高度不变，且菜单四边落在外壳矩形内。
5. 聚焦按钮后 `:focus-visible` 的计算 `outline-width` 大于 0。
6. 会话面板里的宽表在自身容器内横向滚动，表格不被压窄，外壳与窗口都不被撑宽。
7. 输入框单行起步，随内容增高，三行封顶，超出部分转为滚动。

### 守卫：窗口尺寸的唯一写者

`fitContent` 只允许由 `hooks/useFitContent.ts` 调用，`--surface-w` 只允许由 `hooks/useSurfaceWidth.ts` 写入。

刻意不写成「只允许两个文件做布局测量」：`Tooltip`、`MessageStream`、`ZoomablePreview` 等 7 个文件都会读尺寸，用于定位气泡、判断滚动跟随、适配预览，属于组件内部的正当用途。窗口尺寸的所有权才是真正的不变量。

## 测试范围

- 单元层 511 个用例继续覆盖状态、事件、ARIA、键盘与纯函数投影；浏览器层只回答排版问题，不重复业务断言。
- 第 6、7 条替代了原先在 `TextResponse.test.tsx` 里读 CSS 文本的表格断言：静态分析只能证明「写了 `overflow-x: auto`」，证明不了「实际排出来会不会溢出」，这正是本层要消灭的假测试。
- 负向验证是本变更的验收核心：断言通过而负向改动不失败，说明断言没有咬住行为。实际执行了七条：

| 故意改动 | 预期 | 实际 |
| --- | --- | --- |
| `fitContent` 上报 `offsetHeight + 1` | 第 2、3 条失败 | 失败：`expected 49 to deeply equal 48`、`expected 617 to be 616` |
| 模式菜单下移 620px | 第 4 条失败 | 失败：`expected 640 to be less than or equal to 492` |
| `button:focus-visible` 的 outline 宽度改 0 | 第 5 条失败 | 失败：`expected 0 to be greater than 0` |
| 外壳宽度固定为 120px | 第 1 条失败 | 失败：`expected 301 to be less than or equal to 120` |
| 表格 `width: max-content` 改为 `100%` | 第 6 条失败 | 失败：`expected 263 to be greater than 263` |
| 删除输入框 `field-sizing: content` | 第 7 条失败 | 失败：`expected 18 to be greater than 19` |
| 删除输入框 `max-height` | 第 7 条失败 | 失败：`expected 144 to be greater than 144` |

- 反向校准：把 textarea 的 `rows` 从 1 改成 3，第 7 条**不会**失败。`field-sizing: content` 已经接管高度，说明这条断言咬住的是真实排版高度，而不是属性值。

- 不做绝对像素断言，因此用例不依赖 CI 与本机的字体安装差异。

## 曾考虑的替代方案

- **继续用 jsdom 配合 mock 尺寸**：舍弃。要测的对象正是尺寸本身，mock 掉的正是唯一的证据来源。
- **Storybook + Chromatic**：舍弃。会引入整套组件文档站与云服务，主要收益是人工浏览而非 CI 断言，且与仓库「单一测试入口」的现状重复。
- **只做截图基线**：舍弃作为第一步。像素比对跨机器与字体容易假失败，失败时也无法说明是布局错了还是字体换行了；关系型几何断言能直接指出违反了哪条契约。
- **只做 Electron 端到端**：舍弃作为第一步。需要先构建再起真窗口，单轮成本高、定位粒度粗，组件级排版问题会被整应用噪声掩盖。
- **内联 `projects` 配置**：舍弃。会把 `@vitest/browser` 的类型带进单元测试程序，破坏 jest-dom 的正则断言。
- **固定下载 Chromium**：暂不采用。系统 Edge 零下载且满足关系型断言；等要做像素基线、真正需要版本固定时再引入。

## 后果与防回退

- `pnpm test` 现在会真实启动一次 Chromium。Windows 上有 Edge 时无需额外下载；其他平台需要先执行 `pnpm exec playwright install chromium`。
- `vitest` 5 的浏览器 project 必须声明 `browser.instances`，缺少它整个 project 会被静默丢弃且不报错。改动配置后应确认输出里出现 `[layout (chromium)]`。
- 浏览器里没有 Node 的 `global` 标识符，`@testing-library/dom` 会因此崩溃；两个配置都注入 `define: { global: "globalThis" }`。
- 夹具在 setup 里关闭动画与过渡，因为入场动画会改变可测边界；若某天需要验证动画本身，应另开用例并显式恢复。
- 用例数刻意限制在 7 个。浏览器 project 比 jsdom 慢一个量级，新增断言前先确认它确实需要排版，否则留在 jsdom。
- `fitContent` 与 `--surface-w` 的写者被测试锁定；任何业务组件自行改窗口尺寸或覆盖面板宽度都会让守卫失败。
- 测试配置不得 import Node 内置模块（`node:fs`、`node:path` 等），架构检查会拒绝。需要安装探测一类信息时，用环境变量声明，不在配置里读文件系统。
- 仍未被自动化覆盖的边界：Electron 原生窗口（透明、置顶、无边框、抓屏保护）、真实 DPI 与多屏、IME、系统截图与麦克风。这些继续由 Windows 实机验收。

## 验证

- `pnpm --filter @answra/ui test`：81 个文件、522 个用例通过（jsdom 77 文件 511 用例 + 浏览器 4 文件 11 用例）。
- `pnpm --filter @answra/ui typecheck`：通过。
- 七条负向验证按预期失败，见「测试范围」表。
- `pnpm notes:check`、`pnpm tokens:check`、`pnpm verify`：通过。
- 本机渲染引擎：系统 Edge 158.0.4370.61，headless Chromium 内核，零下载。
