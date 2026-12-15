# Note：安装包里的 CLI 缺少原生依赖 node_modules

状态：已实施

## 问题

完整版 0.1.3 覆盖安装后，`answra.cmd` 已正确指向 `Answra Internal.exe`，但在安装目录运行 `answra.cmd --version` 仍失败：

```text
Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'node-datachannel' imported from
...\Answra Internal\resources\cli\main.mjs
```

安装目录的 `resources\cli` 只有 `main.mjs`、`skills/`、`photon_rs_bg.wasm`，没有 `node_modules`；而在仓库内本地测试时，Node 会沿祖先目录解析到工作区根目录的 `node_modules`，掩盖了这个问题。

## 涉及范围

- 代码/模块：`apps/desktop/scripts/cli-packaging.mjs`、`apps/desktop/scripts/audit-packaged-app.cjs`、`apps/desktop/test/cliPackaging.test.ts`
- 相关 Note：[完整版 CLI shim 修复](./2026-12-15-full-installer-cli-shim-executable.md)、[CLI coding 模式与 TUI 移植](../../proposed/architecture/2026-11-12-cli-coding-mode-and-tui-port.md)

## 根因

`apps/cli/scripts/build.mjs` 将 `@napi-rs/keyring`、`node-datachannel` 等原生依赖复制到 `apps/cli/dist/node_modules`，并在 bundle 中把这两个包标记为 external。打包配置用一条 `extraResources` 把 `../cli/dist` 复制到 `resources/cli`。

electron-builder 的 `createFilter` 会无条件跳过复制源根目录的 `node_modules`（`if (relative === "node_modules") return false`），所以 `dist/node_modules` 被静默丢弃。`audit-packaged-app.cjs` 只检查 `resources/cli/main.mjs` 存在，没有检查 CLI 的原生依赖，CI 未能拦截。

## 决定

**把 CLI 的 `node_modules` 作为独立 `extraResources` 条目复制。** `CLI_NODE_MODULES_RESOURCE` 以 `from: "../cli/dist/node_modules"`、`to: "cli/node_modules"` 单独复制；此时 `node_modules` 是复制源根目录本身，内部包路径不再命中 electron-builder 的根目录跳过规则。`applyCliPackaging` 同时注入主 bundle 与原生依赖两项。

**打包审计按平台校验 `resources/cli/node_modules`。** 除主 bundle 外，检查 `@napi-rs/keyring`、`node-datachannel` 以及当前平台对应的 `@napi-rs/keyring-<platform>`、`@node-datachannel/<platform>` 包目录；缺失即阻止打包。

## 修复

- `cli-packaging.mjs` 新增 `CLI_NODE_MODULES_RESOURCE`，`applyCliPackaging` 同时把 `../cli/dist` 与 `../cli/dist/node_modules` 注入 `extraResources`，目标分别为 `resources/cli` 与 `resources/cli/node_modules`。
- `audit-packaged-app.cjs` 检查 CLI 主 bundle 后，按平台校验 `resources/cli/node_modules` 中的 `@napi-rs/keyring`、`node-datachannel` 及对应平台二进制包。
- `cliPackaging.test.ts` 更新配置注入断言，覆盖两项资源路径。
- 同步更新 CLI 架构 Note 与完整版 shim 修复 Note 的验证记录。

## 曾考虑的替代方案

- **把 `apps/cli/dist` 的目录结构改成不叫 `node_modules`：** 舍弃。Node 的 ESM 解析只认 `node_modules`，改名会破坏 external 包解析，除非重写 bundle 的解析逻辑。
- **在 `afterPack` 里手动复制 `dist/node_modules`：** 舍弃。能用但绕过 electron-builder 的声明式配置，`extraResources` 的独立条目已能解决，且审计可统一检查。
- **把 `node-datachannel` 打进 bundle：** 不可行。它是带原生二进制与可选平台包的模块，必须以外置包和目录形式存在。

## 后果与防回退

- Windows 两个 Profile 安装后的 `resources/cli/node_modules` 都包含 CLI 运行所需原生依赖；CLI 不再依赖从工作区祖先目录解析。
- 打包审计会拦截「主 bundle 在但原生依赖缺失」的安装包；后续新增 CLI external 原生依赖时必须同步更新 `apps/cli/scripts/build.mjs` 与审计清单。
- 直接安装 0.1.3 旧包的用户仍需重新下载覆盖安装；在已安装目录手动补 `resources\cli\node_modules` 只能临时绕过。

## 验证

- `apps/desktop/test/cliPackaging.test.ts` 覆盖两项 `extraResources` 注入与路径。
- `node ./scripts/write-electron-builder-config.mjs --profile=full` 后用 `electron-builder --win dir` 打包，确认 `release/full/win-unpacked/resources/cli/node_modules` 含 `@napi-rs`、`@node-datachannel`、`detect-libc`、`node-datachannel`。
- 将生成的 CLI 资源复制到脱离工作区的临时目录，用已安装的 `Answra Internal.exe` 以 `ELECTRON_RUN_AS_NODE=1` 运行 `main.mjs --version`，输出 `answra 0.1.0`；`code --help` 正常显示用法。
