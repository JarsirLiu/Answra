# Note：UI 测试目录的归属规则

状态：已实施

## 问题

`packages/ui/test/` 有 71 个测试文件，其中 58 个在根目录，少数功能另建了子目录。文件本身没有失效，问题是**目录没有一条可执行的归属规则**，同一类测试存在两套先例：

- 面试相关测试 7 个：4 个在 `interview/`，3 个在根目录。新增一个面试测试时，现有代码给出两个互相矛盾的答案。
- 静态源码守卫散落在两处：`themeCss.test.ts`、`conversationTypography.test.ts`、`uiPrimitiveUsage.test.ts` 用 `node:fs` 扫描源码，与 `scripts/design/check-tokens.mjs` 做同一类事；`TextResponse.test.tsx` 里还夹着一条读 CSS 的断言。新规则该落在哪没有答案。
- `test/fixtures/focus-editor-harness.html` 引用 `/test/fixtures/focus-editor-harness.tsx`，该脚本已在 `aff88b6` 删除，只剩一个没有任何消费者的死文件。

这些不影响测试通过，影响的是「下一次该放哪」的判断成本，以及目录作为架构说明的可信度。

## 涉及范围

- `packages/ui/test/` 的目录与文件位置。
- 被移动文件中的相对 import。
- 不放宽、不新增任何测试断言；不修改生产代码、`vitest.config.ts`、包导出或 IPC。
- 不镜像 `src` 的层级目录，不新增 `app/`、`components/`、`hooks/` 这类按层分的桶。

## 决定

### 1. 根目录只放单模块测试

文件名等于被测模块名，加 `.test.ts(x)`。一个入口的多个关注点用 `Module.concern.test.tsx` 平铺，不建子目录；`FloatingBarApp.account`、`FloatingBarApp.conversation` 等 6 个文件继续留在根目录。

### 2. 跨层功能域进同名目录

只有「`src` 里是产品功能、测试又跨多个层」的域才建目录：`asr/`、`tts/`、`interview/`。`app`、`components`、`hooks`、`surfaces` 是层，不是功能，不为它们预建空壳目录。

据此把 3 个根目录的面试测试移入 `interview/`：

- `InterviewDualMode.test.tsx`
- `InterviewIntakePanel.test.tsx`
- `InterviewOnboardingPanel.test.tsx`

### 3. 静态源码守卫进 `guards/`

不渲染、直接扫描源码验证契约的测试集中到 `guards/`：

- `themeCss.test.ts`
- `conversationTypography.test.ts`
- `uiPrimitiveUsage.test.ts`

单个组件自身的 CSS 约束可以留在该组件测试里；但「实际排出来会不会溢出」不属于静态断言，必须进 `browser/`——`TextResponse.test.tsx` 里读 CSS 文本的表格断言已因此迁出。

### 4. 基础设施目录保持原义

- `browser/`：唯一运行真实浏览器的目录，用例文件名必须是 `*.browser.test.tsx`；`setup.ts`、`harness.tsx`、`a11y.ts` 与用例同处。
- `support/`：jsdom 共享夹具与纯构造器。
- `setup.ts`：jsdom 全局 setup。
- `fixtures/`：只在有真实消费者时存在。本次删除唯一的死文件后，该目录一并消失；未来需要时随消费者一起加回。

### 5. 扩展触发条件

根目录当前保留 60 个单模块测试。若根目录超过约 80 个测试文件，或某个模块前缀出现大量互不相关的关注点，再评估引入按层分的第二级目录；不提前为 1–2 个文件建目录。

### 6. 长文件与共享夹具

- 单个测试文件超过约 300 行，或一个文件同时覆盖多个入口时，按入口拆成 `Module.concern.test` 平铺在根目录；被拆的家族保留统一前缀（`toolCallRenderers.read`、`toolCallRenderers.edit`、…）。
- 多个测试文件共用的构造器进 `support/`，不逐文件复制。`conversationView` 的帧构造器与 `toolCallRenderers` 的 `toolPart` / `expand` 都按此放置。
- 夹具本身按职责拆文件，但保留一个统一入口：`support/floatingBarHarness.ts` 只做再导出，帧构造在 `sessionFrames`、流式折叠在 `conversationStream`、桥接对象在 `conversationBridge`、DOM 动作在 `shellActions`。
- 拆文件不改变断言与用例数量；拆分是否成立由同一个 Vitest 运行验证，不引入新的测试入口。

## 模块边界

- `packages/ui/test/`：只放测试、夹具与测试辅助；夹具不得被生产代码 import。
- 根目录：单模块测试，按模块名唯一，不按层分组。
- `asr/`、`tts/`、`interview/`：跨层功能域，域内不再按 `src` 层级细分。
- `guards/`：静态源码契约，不渲染、不启动浏览器。
- `browser/`：真实浏览器用例与专用夹具。
- `support/`：jsdom 夹具。
- 不涉及：生产代码、测试配置、门禁脚本、发布 Profile。

## 测试范围

- 覆盖：移动后的 6 个测试仍被原有 project 收录——单元 project 的 `test/**/*.test.{ts,tsx}` 与布局 project 的 `test/browser/**/*.browser.test.tsx` 均未改配置。
- 覆盖：面试、ASR、TTS 的既有行为断言与三个静态守卫的断言原样保留；目录规则本身不改变断言，后续新增的 L2 用例与长文件拆分另记，当前为 81 个文件、522 个用例。
- 不覆盖：本次不新增任何行为断言，也不修改生产代码；目录归属规则本身由文档与评审约束，不由测试断言证明。
- 不覆盖：`browser/` 之外的目录不会进入真实浏览器；`guards/` 不渲染、不启动浏览器。

## 曾考虑的替代方案

- **完全镜像 `src` 层级**：舍弃。需要移动 52 个根文件，并产生大量只放 1–2 个文件的目录；`components/` 还要再分 `chat/panels/tool-call`。仓库内 `apps/desktop/test` 就是 63 个文件平铺，镜像不是既有惯例；71 个文件的规模也不需要通过层级来导航。
- **保持现状，只补文档**：舍弃。文档无法消除「3 个在根、4 个在子目录」的先例冲突，下一个人仍会按自己看到的先例放置。
- **测试与源码同目录（co-location）**：舍弃。会改变 `packages/ui` 的源码布局与构建输入，改动面远大于本次问题；测试文件也会进入生产目录的浏览路径。
- **把所有静态守卫并进 `scripts/design/`**：本次不做。`guards/` 与现有 Vitest 门禁同属一条命令，失败信息与测试报告在一起；合并到脚本需要另建报告通道，收益不足。
- **按「根目录文件数」强制分桶**：舍弃。数量不是归属依据，会为了凑阈值把同一模块的测试拆开。

## 后果与防回退

- 新增单模块测试放根目录；新增跨层功能测试，先确认该功能是否已有同名目录，没有则在该功能出现第二个跨层测试时建立。
- 新增静态源码契约放 `guards/`，不要再塞进组件测试。
- `browser/` 之外的用例不会进入真实浏览器，也不应为了几何断言在 jsdom 里 mock 尺寸。
- 删除 `fixtures/focus-editor-harness.html` 后，`test/fixtures/` 不再存在；新增夹具必须与消费者同一笔变更提交，禁止留空目录或死引用。
- 目录数量减少一个（`fixtures/`），新增一个（`guards/`）；根目录测试文件从 58 降到 52。
- 长文件按入口拆分后，根目录为 60 个测试文件——新增的是同一模块的关注点，不是新模块；`support/` 从 1 个文件增加到 7 个（统一入口 + 三个夹具分片 + 两个构造器 + 原有文件）。

## 验证

- `pnpm --filter @answra/ui test`：单元与浏览器两个 project 均通过，共 81 个文件、522 个用例。
- `pnpm verify`：lint、typecheck、db、全部测试、发布 Profile、架构、令牌检查通过。
- `node scripts/docs/check-notes.mjs --base origin/main`：严格模式通过。
- 本次不修改断言，测试结果与改动前一致；移动后的 3 个面试测试与 3 个守卫测试必须出现在同一个 Vitest 运行里，不能被 include 漏掉。
