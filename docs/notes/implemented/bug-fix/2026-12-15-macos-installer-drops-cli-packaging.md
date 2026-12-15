# Note：macOS 安装包移除 CLI 打包并修复 answer 跨架构构建

状态：已实施

## 问题

`Build installers` 的 `Build macos both answer installer` job 在 `Package installer` 阶段失败：arm64 runner 一次构建 arm64/x64 双架构 answer 应用时，x64 应用的 `resources/cli/node_modules` 缺少 `@napi-rs/keyring-darwin-x64` 和 `@node-datachannel/darwin-x64`，被 `afterPack` 审计拦截。`Publish Answer installers` 因此被跳过，Release v0.1.3 的资产一直停留在旧构建。

同时，macOS 安装包本来就没有可用的终端命令入口：既没有 POSIX shim，也没有 `/usr/local/bin/answra` 链接，却无条件携带了 Windows 的 `answra.cmd` 和整套 CLI 资源。用户已明确决定不为 macOS CLI 付出额外安装器/签名成本，macOS 安装包不提供 CLI。

## 涉及范围

- 打包脚本：`apps/desktop/scripts/cli-packaging.mjs`、`apps/desktop/scripts/write-electron-builder-config.mjs`、`apps/desktop/scripts/audit-packaged-app.cjs`
- 打包入口：`apps/desktop/package.json` 的 `package:*` / `dist:mac*`
- 工作流：`.github/workflows/answer-macos.yml`
- 测试：`apps/desktop/test/cliPackaging.test.ts`
- 文档：`README.md`、`AGENTS.md`、[CLI coding 模式与 TUI 移植](../../proposed/architecture/2026-11-12-cli-coding-mode-and-tui-port.md)、[Windows 安装器把安装目录加入 PATH](../feature/2026-12-15-windows-installer-adds-cli-to-path.md)、[CLI 缺少原生依赖 node_modules](./2026-12-15-cli-installer-missing-native-node-modules.md)

## 根因

- `apps/cli/scripts/build.mjs` 的 `copyNativePackage()` 通过 `packageRequire.resolve()` 复制当前宿主能解析的可选依赖；macOS arm64 runner 上只安装了 `darwin-arm64` 原生包，不会得到 `darwin-x64`。
- 打包配置此前对所有平台无条件注入 CLI bundle、CLI `node_modules` 与 `answra.cmd`；`audit-packaged-app.cjs` 又对 macOS 按目标架构要求 `darwin-${arch}` 原生包。answer 的 macOS 双架构必须由同一个 job 产出以共享同一份 `latest-mac.yml`，于是跨架构 CLI 依赖缺失在 x64 应用审计时暴露。
- full 的 macOS 按架构拆在原生 runner 上构建，所以之前没有暴露；但 full 同样携带了无效的 Windows shim 与无用 CLI 资源。

## 决定

**CLI 打包仅限 Windows（`win32`）；macOS 安装包移除全部 CLI 资源与命令入口。**

- `cli-packaging.mjs` 新增 `resolvePackagingPlatform(args)`，要求显式传入唯一的 `--platform=win32|darwin`；`applyCliPackaging(config, { platform, windowsShimSource })` 只对 `win32` 注入 `CLI_RESOURCE`、`CLI_NODE_MODULES_RESOURCE` 与 `answra.cmd`，对 `darwin` 不改动配置。
- `write-electron-builder-config.mjs` 按 `--platform` 生成配置：Windows 生成并挂载 Profile 专属 `answra.cmd`，macOS 不生成 shim 并删除 `.release-audit/<profile>/answra.cmd` 残留。
- `apps/desktop/package.json` 的 `package:*` 全部显式传 `--platform`；`dist:mac*` 不再执行 `pnpm build:cli`。
- `audit-packaged-app.cjs` 在 Windows 保留 CLI bundle、目标架构原生依赖与 shim 指向校验；在 macOS 反向校验 `Resources/cli`、`Contents/answra.cmd` 与 app 根目录 `answra.cmd` 均不存在。
- `.github/workflows/answer-macos.yml` 的 `Build CLI bundle` 仅在 Windows job 执行；Windows 校验步骤增加打包态 `win-unpacked/answra.cmd --version` 冒烟。
- 移除内容：macOS 安装包中的 `resources/cli`、CLI 原生依赖和 `answra.cmd`；macOS 不提供 `answra` 命令。重新引入条件：macOS 需要明确的终端入口方案（例如带 `postinstall` 链接的 `.pkg` 或用户显式执行的安装脚本）并处理未签名 Gatekeeper 流程；同时必须为双架构 CLI 显式准备 `darwin-x64`/`darwin-arm64` 原生依赖，不能依赖构建宿主的 `resolve()`。

## 修复

- `cli-packaging.mjs` 从无条件注入改为按显式平台分发：`win32` 注入 CLI 资源与 shim，`darwin` 不修改配置；新增 `resolvePackagingPlatform()` 校验必需的 `--platform` 参数。
- `write-electron-builder-config.mjs` 按平台生成配置并只对 Windows 生成 `answra.cmd`；macOS 额外清理旧 shim，避免审计目录残留。
- `audit-packaged-app.cjs` 抽取 `auditWindowsCli()` 与 `auditMacosWithoutCli()`：Windows 校验 bundle、原生依赖与 shim/主程序指向；macOS 断言 CLI 资源与 shim 都不存在。
- `apps/desktop/package.json` 与 `answer-macos.yml` 同步：macOS 不再构建 CLI bundle，Windows 增加打包态 `answra.cmd --version` 冒烟。

## 曾考虑的替代方案

- **给 pnpm 加 `supportedArchitectures` 并让 CLI 构建显式复制双架构原生包：** 本期舍弃。虽然能让双架构 CLI 通过审计，但 macOS 仍然没有命令入口，用户已决定不支持 macOS CLI；携带约额外体积的资源没有产品价值。
- **保留 macOS CLI bundle，只移除 `answra.cmd`：** 舍弃。没有 shim 的资源无法使用，还会在双架构打包时继续要求跨架构原生依赖，正是本次 CI 失败的根因。
- **增加 macOS `.pkg` + `/usr/local/bin/answra` 链接：** 舍弃。需要维护另一套安装产物与签名/授权体验；用户明确不采用，macOS 不支持 CLI。
- **把 answer 的 macOS 双架构拆成两个 job：** 舍弃。两次 `electron-builder` 调用会互相覆盖 `latest-mac.yml`，导致更新清单只剩一个架构。

## 后果与防回退

- macOS answer/full 安装包不再包含 CLI 资源与 `answra.cmd`，跨架构 answer 构建不再依赖宿主的 CLI 原生包；Windows answer/full 的 CLI、shim 与 PATH 行为不变。
- macOS 用户无法从安装包运行 `answra`；CLI 仍可从源码构建后在系统 Node 22.13+ 运行。
- 显式 `--platform` 防止脚本按宿主隐式生成平台错误配置；macOS 审计会拦截以后误把 CLI 资源或 Windows shim 加回安装包的改动。

## 验证

- `apps/desktop/test/cliPackaging.test.ts` 覆盖 Windows 注入、macOS 原样保留配置、平台参数必填/非法值拒绝与缺失 shim 报错。
- 分别运行 `node ./scripts/write-electron-builder-config.mjs --profile=answer|full --platform=win32|darwin` 检查产物：Windows 配置含两项 CLI `extraResources` 与 `answra.cmd`，macOS 配置不含 CLI 资源或 `answra.cmd`，且旧 shim 被清理。
- 本机 `apps/desktop/release/win-unpacked` 与 `apps/desktop/release/full/win-unpacked` 执行 `answra.cmd --version` 均输出 `answra 0.1.0` 且退出码为 0。
- 本地运行 `pnpm verify`、`pnpm notes:check` 与目标测试。
