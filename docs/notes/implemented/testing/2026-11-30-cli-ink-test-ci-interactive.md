# Note：Ink 裸 render 在 CI 下必须显式开启交互

状态：已实施

## 问题

GitHub Actions（Windows、`CI=true`）上 `apps/cli` 的 `statusLine.test.tsx` 三个用例全部失败，断言报 `expected '' to contain 'ctx 45k/256k'`：测试用 `ink` 的 `render()` 加自定义假 stdout 抓帧，拿到的 `stdout.chunks` 是空字符串。本地不带 `CI` 环境变量时，同一文件三个用例全过。

根因在 Ink 8：`resolveInteractiveOption()` 取 `interactive ?? (!isInCi && Boolean(stdout.isTTY))`，CI 探测优先于假 stdout 的 `isTTY=true`，于是 `interactive` 被判为 false。`renderFrame()` 的非交互分支只写 static output，不写正文帧（正文只记进 `lastOutputToRender`），`waitUntilRenderFlush()` 因此抓不到任何可见输出。测试等的是正文帧，却让 Ink 走了一条明确不写正文的路径。

## 涉及范围

- 测试：`apps/cli/test/tui/chrome/statusLine.test.tsx`。
- 运行时行为：无变化，只修测试机制。
- 相关 Note：[CLI TUI 测试不再用墙钟猜测渲染完成](./2026-11-19-cli-tui-render-timing.md) 处理负载下的时序；本篇处理 CI 下的交互模式，两者互不替代。

## 决定

- 在 `render()` 选项里显式传 `interactive: true`，覆盖 Ink 的 CI 探测。假 stdout 自带 `isTTY=true` 与 80×24 尺寸，交互渲染路径与本地一致。
- 保留 `waitUntilRenderFlush()` 与 `nextFrame()` 的现有同步方式，不改断言、不降 worker 数。
- 其他 TUI 测试继续用 `ink-testing-library`（它自己处理交互模式），不跟着改；只有裸 `render` + 假 stdout 抓帧的测试需要显式选项。

## 测试范围

- 状态行三个用例在 `CI=true` 下分别覆盖：上下文 token 对替代百分比、模型名过长时 token 对仍可见、压缩后估算可见而请求前估算隐藏。
- 不扩大到整条 CLI 运行时；只验证测试抓帧机制在 CI 与本地行为一致。

## 曾考虑的替代方案

- **在 CI workflow 里清掉 `CI` 环境变量：** 舍弃。会让 CI 与本地环境分叉，也影响其他依赖 CI 探测的工具。
- **给假 stdout 补 `isTTY=true`：** 该属性本来就存在且无效——Ink 的 CI 探测优先于 `isTTY`。
- **改用 `ink-testing-library` 重写该测试：** 舍弃。当前测试还要核对真实帧内容，换库会增加无谓改动；显式 `interactive` 是最小修复。
- **CI 上跳过这三个用例：** 舍弃。CI 正是最需要锁住状态行输出的环境。

## 后果与防回退

- 新增用 `ink` 的 `render()` 加自定义 stdout 抓帧的测试时，必须显式传 `interactive: true`，否则 CI 上必然拿到空帧。
- 排查「本地过、CI 空帧」时先看 Ink 的 `interactive` 解析结果，不要先怀疑断言或时序。
- `waitUntilRenderFlush()` 只保证已排队的帧写完，不保证非交互路径会产出帧；两者职责不同。

## 验证

- `CI=true pnpm --filter @answra/cli exec vitest run test/tui/chrome/statusLine.test.tsx --maxWorkers=1`：修改前 3 failed（复现 CI 的 `expected ''`），修改后 3 passed。
- `CI=true pnpm --filter @answra/cli test`：64 个测试文件、424 个测试全部通过。
