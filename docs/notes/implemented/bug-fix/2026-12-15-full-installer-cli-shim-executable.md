# Note：完整版安装包的 CLI shim 指向了不存在的可执行文件

状态：已实施

## 问题

安装 full（完整版）Windows 安装包后，在安装目录运行 `answra.cmd code` 无法启动 CLI，cmd 报错找不到 `Answra.exe`；README 中写的 `answra code` 无法使用。answer 安装包不受影响。

## 涉及范围

- 代码/模块：`apps/desktop/scripts/cli-packaging.mjs`、`apps/desktop/scripts/write-electron-builder-config.mjs`、`apps/desktop/scripts/audit-packaged-app.cjs`、`apps/desktop/test/cliPackaging.test.ts`
- 打包配置：Windows `answra.cmd` 改为按 Profile 生成；删除静态 `apps/desktop/resources/cli/answra.cmd`
- 相关 Note：[CLI coding 模式与 TUI 移植](../../proposed/architecture/2026-11-12-cli-coding-mode-and-tui-port.md)、[安装包功能裁切与发布 Profile](../architecture/2026-11-01-answer-only-release-profile.md)、[安装包 CLI 缺少原生依赖 node_modules](./2026-12-15-cli-installer-missing-native-node-modules.md)

## 根因

`answra.cmd` 是提交在 `resources/cli/answra.cmd` 的静态脚本，写死了 `"%~dp0Answra.exe"`。这个文件名只对 answer Profile 成立：answer 的 `productName` 是 `Answra`，主程序为 `Answra.exe`；full Profile 的 `productName` 是 `Answra Internal`，electron-builder 按 `productName` 生成主程序 `Answra Internal.exe`。full 安装目录里没有 `Answra.exe`，shim 必然以 9009 失败。

打包审计只检查 `answra.cmd` 文件存在，没有校验它指向的可执行文件与当前 Profile 的实际主程序一致，因此 CI 没能拦截。

另外，Windows 安装器按既有设计不把安装目录加入 PATH：即使在安装目录内修正 shim，用户在普通终端直接敲 `answra code` 仍会找不到命令，需要运行安装目录内的 `answra.cmd code` 或自行把安装目录加入 PATH。

## 决定

**Windows shim 按 Profile 的实际可执行文件名生成。** `write-electron-builder-config.mjs` 在应用 Profile 的 builder 覆盖后读取 `win.executableName ?? executableName ?? productName`，用 `windowsCliShimContent()` 生成 `.release-audit/<profile>/answra.cmd`，并通过 `extraFiles` 安装为安装目录根部的 `answra.cmd`。不再保留写死 exe 名的静态 shim。

**打包审计校验 shim 内容与主程序存在。** `afterPack` 在 Windows 上读取安装目录的 `answra.cmd`，要求包含 `"%~dp0<productFilename>.exe"`，并确认该 exe 存在；两个条件任一不满足都让打包失败。

**当轮未自动注册 PATH。** 后续用户指出常规软件安装后应可直接使用命令，已由 [Windows 安装器把安装目录加入 PATH](../feature/2026-12-15-windows-installer-adds-cli-to-path.md) 补齐；本 Note 只保留 shim 本身的目标可执行文件修复。

## 修复

- `cli-packaging.mjs` 新增 `windowsCliShimContent(executableName)` 与 `resolveWindowsExecutableName(config)`；`applyCliPackaging` 必须接收生成的 shim 路径，缺失直接报错。
- `write-electron-builder-config.mjs` 写出 Profile 专属 shim 并写入 electron-builder 的 `extraFiles`。
- `audit-packaged-app.cjs` 校验 shim 指向 `productFilename` 对应 exe，并检查 exe 存在。
- 删除静态 `apps/desktop/resources/cli/answra.cmd`。
- `cliPackaging.test.ts` 覆盖 shim 内容、配置注入、answer/full 真实 Profile 解析出的可执行文件名；README 与 AGENTS 同步入口说明。

## 曾考虑的替代方案

- **在静态 shim 里同时尝试 `Answra.exe` 和 `Answra Internal.exe`：** 舍弃。能立刻同时跑通两个 Profile，但把产品名重复写进脚本，新增或改名 Profile 时仍会静默失效；按配置生成可以从单一事实来源推导。
- **让 full 的执行文件名也改成 `Answra.exe`：** 舍弃。会改变已发布完整版的安装目录、快捷方式与升级身份，影响范围远大于修 CLI；用户安装目录里还可能是 `Answra Internal.exe`。
- **把安装目录自动加入用户 PATH：** 本次不做。需要 NSIS 自定义安装/卸载宏、清理旧 PATH 项并处理环境变量广播，超出这次 bug 修复范围；先通过 README 说明安装目录入口，是否需要自动注册另行决策。

## 后果与防回退

- full 与 answer 安装目录的 `answra.cmd` 都会调用各自实际的主程序；后续新增 Profile 或修改 `productName` 时，shim 自动跟随。
- `applyCliPackaging` 缺少 shim 源文件会直接失败，防止回退到某个静态脚本。
- 审计强制校验 shim 目标与 `productFilename` 一致，避免再次出现「文件在但指向不存在的 exe」。
- 用户仍需在安装目录运行 `answra.cmd code`（Windows）或自行加入 PATH；macOS 安装包仍没有 POSIX shim。

## 验证

- `apps/desktop/test/cliPackaging.test.ts`：两个 Profile 都注入 CLI `extraResources` 与生成的 `extraFiles`；shim 含 `ELECTRON_RUN_AS_NODE=1`、正确 exe 与 `resources\cli\main.mjs`；真实 `release-profiles.json` 解析出 answer=`Answra`、full=`Answra Internal`。
- 命令：`pnpm --filter @answra/desktop test -- cliPackaging`。
- 本机旧 `release/full/win-unpacked` 复现：`answra.cmd --version` 因 `Answra.exe` 不存在返回 9009；改用同目录 `Answra Internal.exe` 执行 `resources/cli/main.mjs --version` 输出 `answra 0.1.0`。下一次 CI 构建后需重新安装完整版并验证 `answra.cmd code` 可启动。
- 覆盖安装后实测发现第二个问题：`resources/cli/node_modules` 未被打包，运行 shim 报 `ERR_MODULE_NOT_FOUND: node-datachannel`；已由 [安装包 CLI 缺少原生依赖 node_modules](./2026-12-15-cli-installer-missing-native-node-modules.md) 修复，需再次覆盖安装后验证。
