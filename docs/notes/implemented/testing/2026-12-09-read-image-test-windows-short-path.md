# Note：Read 图片测试夹具解析 Windows 短路径

状态：已实施

## 问题

CI（`windows-latest`）在 `apps/agent/test/core/tool/readImage.test.ts` 上失败：用例期望 `filePath` 是工作区相对路径 `chart.png`，实际得到 `C:/Users/runneradmin/AppData/Local/Temp/answra-read-image-.../chart.png`。

根因是测试夹具与工具实现使用了不同的路径拼写：

- GitHub Windows runner 把 `TEMP` 设为 8.3 短路径（`C:\Users\RUNNER~1\AppData\Local\Temp`），`os.tmpdir()` 原样返回短路径；
- 工具内部 `resolveToolTarget` 对目标执行 `fs.realpath`，返回 `C:\Users\runneradmin\...` 长路径；
- `displayPath` 用短路径工作区根对长路径目标做 `path.relative`，得不到工作区内相对路径，按设计回退成绝对路径。

这是测试夹具的问题，不是展示路径规则的问题：工作区外文件仍应显示绝对路径。

## 涉及范围

- 代码/模块：[`apps/agent/test/core/tool/readImage.test.ts`](../../../../apps/agent/test/core/tool/readImage.test.ts) 的 `createRoot`。
- 不修改生产代码、工具输出契约、路径解析规则或其他测试。
- 相关 Note：[工作区默认根不是安全边界](../architecture/2026-11-09-workspace-default-root-not-boundary.md)（`realpath` 语义来源）。

## 决定

测试创建临时目录后先 `fs.realpath`，再作为 `workspaceRoot` 注入 `ToolContext`，让夹具路径与工具内部的 `realpath` 结果一致。这与同目录已有做法一致：`workspace.test.ts`、`edit.test.ts`、`glob.test.ts`、`grep.test.ts`、`builtinTools.test.ts` 都先解析临时目录。

## 测试范围

- 只覆盖受影响的用例：`readImage.test.ts` 的展示路径断言，以及其他依赖 `createRoot` 的图片用例。
- 验证方式：把 `TEMP`/`TMP` 指向一个真实的 8.3 短路径（`...\Temp\AN6114~1`），先回退修复复现失败，再应用修复确认通过。

## 曾考虑的替代方案

- **在 Vitest 全局 setup 中把 `TEMP`/`TMP` 重写为长路径：** 舍弃。能一次性覆盖所有测试，但要改多个包的 Vitest 配置并引入跨包共享 setup；当前仓库已有按文件 `realpath` 夹具的稳定模式，先沿用。
- **修改生产 `displayPath`，对工作区根也做 `realpath` 后再比较：** 舍弃。本次失败是测试夹具产生的短路径，生产侧工作区根来自用户选择或进程 cwd，通常是长路径；为罕见拼写差异在纯展示函数里加入同步磁盘调用，不符合当前防御预算。
- **放宽测试断言，匹配任意绝对路径：** 舍弃。那会放弃「工作区内必须显示相对路径」这条行为证据，而不是修正夹具环境。

## 后果与防回退

- 新增依赖 `createRoot` 的工作区相对路径断言时，临时目录夹具必须先 `realpath`；不要再直接使用 `fs.mkdtemp` 的返回值。
- 该修改只影响测试，不改变任何运行时行为；`displayPath` 对工作区外路径继续返回绝对路径。

## 验证

- 短路径环境复现：`TEMP/TMP=...\Temp\AN6114~1` 下运行 `readImage.test.ts`，修复前 1 个用例失败，失败信息与 CI 一致。
- 同一短路径环境下应用修复后：`readImage.test.ts` 13 个用例全部通过。
- 常规环境：`readImage.test.ts`、`read.test.ts`、`workspace.test.ts` 共 40 个用例通过；biome 检查通过。
