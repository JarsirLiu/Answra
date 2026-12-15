# Note：Windows 安装器把安装目录加入 PATH

状态：已实施

## 问题

此前 Windows 安装包只把 `answra.cmd` 放进安装目录，但不把安装目录加入 PATH。用户安装后在普通终端输入 `answra code` 会提示无法识别命令，需要手动进入安装目录运行 `answra.cmd` 或自行配置环境变量，不符合常规桌面软件的命令行体验。

## 涉及范围

- 打包配置：`apps/desktop/package.json` 的 `build.nsis.include`
- 安装脚本：`apps/desktop/build/installer.nsh`
- 文档：`README.md`、`AGENTS.md`、[CLI coding 模式与 TUI 移植](../../proposed/architecture/2026-11-12-cli-coding-mode-and-tui-port.md)
- 测试：`apps/desktop/test/installerNsis.test.ts`
- 相关 Note：[完整版 CLI shim 修复](../bug-fix/2026-12-15-full-installer-cli-shim-executable.md)、[CLI 缺少原生依赖 node_modules](../bug-fix/2026-12-15-cli-installer-missing-native-node-modules.md)

## 影响表面

- Windows 安装/覆盖安装成功后，安装目录进入当前用户或所有用户的 PATH；新开的终端可以直接运行 `answra code`。
- 卸载或升级移动目录时，只移除该安装目录对应的 PATH 项，不覆盖用户的其余环境变量。
- 已打开的终端和资源管理器不会自动刷新环境变量，需要重新打开；这是 Windows 广播机制的限制。
- macOS 安装包不包含 CLI 资源或终端命令入口，行为见 [macOS 安装包移除 CLI 打包](../bug-fix/2026-12-15-macos-installer-drops-cli-packaging.md)。

## 决定

**安装时把 `$INSTDIR` 追加到 PATH，卸载时移除。** electron-builder 的 NSIS `include` 指向 `build/installer.nsh`：

- `customInstall` 读取当前安装模式的 PATH（per-user 写 `HKCU\Environment`，all-users 写 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`），用 NSIS `WordFunc.nsh` 的 `${WordAdd} ... "+$INSTDIR"` 按分号分词、大小写不敏感判重后写回，再广播 `WM_SETTINGCHANGE`。
- `customUnInstall` 用 `${un.WordAdd} ... "-$INSTDIR"` 只移除该目录这一项，保留其他 PATH 项并广播变更。
- 不新增全局可执行文件；答案版与完整版的安装目录各自包含 `answra.cmd`，由它调用同目录主程序。两个版本同时安装时，PATH 中靠前的目录优先。

## 曾考虑的替代方案

- **在 `%LOCALAPPDATA%\Programs` 之外再放一个全局 shim：** 舍弃。安装目录可自定义且分 per-user/per-machine，维护第二份 shim 和目标路径更易出错；直接写 PATH 是常规 NSIS 安装器做法。
- **让用户手动配置 PATH 或继续在安装目录内执行：** 舍弃。用户明确要求常规安装后即可使用命令，手动配置不属于安装器应交给用户的步骤。
- **用 PowerShell/`setx` 修改 PATH：** 舍弃。`setx` 会截断超过 1024 字符的值，PowerShell 又引入额外启动与执行策略问题；NSIS 3 的字符串上限为 8192，原生注册表读写即可完成并支持 per-machine。

## 后果与防回退

- Windows 安装/覆盖安装后新开的终端可直接运行 `answra code`；已打开的终端需重新打开才能读取新 PATH。
- 卸载器会移除安装目录条目，不会删除用户 PATH 中其他内容；升级移动安装目录时由旧卸载、新安装分别处理条目。
- `build/installer.nsh` 必须保持 ASCII：NSIS 按 ACP 读取 `.nsh`，中文注释会直接导致编译失败；测试同时约束 ASCII 与 PATH 宏关键语句。
- macOS 安装包仍是普通 app bundle，不包含 CLI shim 或 `/usr/local/bin` 链接；未签名 macOS 包不提供终端命令入口。

## 验证

- `apps/desktop/test/installerNsis.test.ts` 校验 `nsis.include` 与脚本关键语句。
- 用缓存中的 NSIS 3.0.4.1 单独编译包含 `build/installer.nsh` 的脚本通过；`WordAdd` 添加、大小写不敏感判重、移除与空 PATH 行为均用独立 NSIS 可执行验证。
- 本机 `electron-builder --config .release-audit/answer/electron-builder.json --win nsis` 成功生成 `Answra-Setup-0.1.3-x64.exe`，确认自定义 include 被实际加载并编译。
