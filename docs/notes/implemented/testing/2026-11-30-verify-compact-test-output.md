# Note：verify 的测试输出改为紧凑 reporter

状态：已实施

## 问题

`pnpm verify` 的输出过长，主要来自 `pnpm test`：13 个包各跑 vitest，TTY 下默认 reporter 会把每个 describe/it 逐行打印，CI 日志也随之膨胀。用户质疑这是不是必要的门禁成本，并对照了 OpenCode——后者根脚本根本没有 `verify`，`test` 甚至是 `echo 'do not run tests from root' && exit 1`，CI 按包分别跑，`check` 只有 lint + typecheck。所以长输出是 Answra 自己的脚本选择，不是行业惯例。

## 涉及范围

- 脚本：根 `package.json` 的 `test`，只加 reporter 与静音参数。
- 门禁项：不变。`verify` 仍是 lint → notes:hint → typecheck → db:check → test → profiles:check → architecture:check → tokens:check，husky pre-push 与 CI 的判定逻辑都不动。
- 运行时代码、测试断言：无变化。

## 决定

- 根 `test` 脚本改为 `pnpm -r --workspace-concurrency=2 --if-present test --maxWorkers=4 --reporter=dot --silent`。所有包的 `test` 都是 `vitest run`，参数通用。
- `dot` 把每个测试压成一个点，TTY 下不再逐用例刷屏；`--silent` 屏蔽测试里的 `console.log`/`stderr` 噪声。两者必须一起用：只加 `dot` 时 vitest 会把原本在非 TTY 下隐藏的 console 输出全部打出来，实测日志从 199 行涨到 1119 行；加上 `--silent` 后降到 170 行。
- 不拆 `verify` 成「快版 / 全量版」。那会改门禁流程，需要同步 AGENTS.md 与 Note，收益不抵成本。
- 不在 CI workflow 里单独换 reporter：CI 与本地共用根 `test` 脚本，行为保持一致。

## 测试范围

- 成功路径：`CI=true pnpm test` 全量退出码 0，11 个有测试的包全部通过，日志 170 行（原默认 reporter 重定向日志 199 行，TTY 下更长）。
- 失败路径：故意写一个失败用例，用相同 reporter 参数运行，断言差异、文件行号与堆栈完整打印，`--silent` 只屏蔽测试自身的 console 输出，不吞失败信息。
- 探针用例已删除，不留在仓库。

## 曾考虑的替代方案

- **只加 `--reporter=dot`：** 实测失败。非 TTY 下 console 噪声全开，日志反而膨胀 5 倍。
- **`--reporter=basic`：** 舍弃。它仍是每文件一行，非 TTY 下与默认 reporter 收益接近，TTY 下也不如点阵紧凑。
- **拆分 verify：** 舍弃。门禁流程变化需要同步文档与 CI，超出「缩短日志」的目标。
- **降低 worker 数：** 舍弃。影响运行时间而非输出量，且会掩盖并行竞态。

## 后果与防回退

- 新增测试不要依赖 `console.log` 作为可观察结果；`--silent` 下这类输出不会出现在日志里。断言必须依赖真实的渲染文本、端口调用或返回值。
- 失败时 vitest 仍打印完整 diff 与堆栈；若需要查看用例级过程输出，可临时直接运行 `pnpm --filter <pkg> exec vitest run <file>`（不带 `--silent`）。
- 改 reporter 前必须同时测「成功日志行数」和「失败详情是否可见」，只看前者会漏掉 `--silent` 吞信息的风险。

## 验证

- `CI=true pnpm test`：EXIT=0，agent 945、UI 458、desktop 449、CLI 424 等全部通过，日志 170 行。
- 故意失败探针：`EXIT=1`，`AssertionError: expected 'actual' to be 'expected'`、文件行号与代码片段均完整输出，探针 stdout 被隐藏。
- `pnpm notes:check`、`git diff --check`：通过。
