/** 桌面安装包中的 CLI 资源与 Windows shim；不新增独立可执行文件。 */
export const CLI_RESOURCE = Object.freeze({
  from: "../cli/dist",
  to: "cli",
  filter: ["**/*"],
});

/**
 * Windows shim 必须调用当前 Profile 实际安装的可执行文件：
 * answer 的 productName 是 `Answra`（`Answra.exe`），full 是 `Answra Internal`
 * （`Answra Internal.exe`）。写死其中一个名字会让另一个 Profile 的 CLI 打不开。
 */
export function windowsCliShimContent(executableName) {
  return [
    "@echo off",
    "setlocal",
    'set "ELECTRON_RUN_AS_NODE=1"',
    `"%~dp0${executableName}.exe" "%~dp0resources\\cli\\main.mjs" %*`,
    "exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n");
}

export function resolveWindowsExecutableName(config) {
  return config.win?.executableName ?? config.executableName ?? config.productName ?? "Answra";
}

export function applyCliPackaging(config, windowsShimSource) {
  if (windowsShimSource === undefined) {
    throw new Error("缺少 Windows CLI shim 源文件；shim 必须按 Profile 生成");
  }
  config.extraResources = [...(config.extraResources ?? []), CLI_RESOURCE];
  config.extraFiles = [...(config.extraFiles ?? []), { from: windowsShimSource, to: "answra.cmd" }];
}
