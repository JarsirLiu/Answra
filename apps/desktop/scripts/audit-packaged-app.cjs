const { readFile, stat } = require("node:fs/promises");
const { dirname, join } = require("node:path");
const { extractFile, listPackage } = require("@electron/asar");

/**
 * These packages are consumed at build time by Vite/esbuild and already live in
 * out/ or dist/. They must never be copied again as runtime dependencies.
 */
const bundledOnlyScopes = [
  "@ai-sdk/",
  "@answra/",
  "@codemirror/",
  "@floating-ui/",
  "@iconify/",
  "@iconify-json/",
  "@lezer/",
  "@marijn/",
  "@napi-rs/",
  "@opentelemetry/",
  "@shikijs/",
  "@standard-schema/",
  "@tiptap/",
  "@ungap/",
  "@vercel/",
];
const bundledOnlyPackages = new Set([
  "ai",
  "docx-preview",
  "jszip",
  "katex",
  "lucide-react",
  "pdfjs-dist",
  "react",
  "react-dom",
  "react-markdown",
  "shiki",
  "vscode-icons-js",
]);
const bundledOnlyPrefixes = ["prosemirror-", "rehype-", "remark-"];
/**
 * 原生 external 依赖：由 esbuild external + electron-builder asarUnpack 提供，
 * 必须出现在 app.asar.unpacked，不能按 bundled-only 拒绝。
 */
const nativeRuntimePackages =
  /^(?:@napi-rs\/keyring(?:-|$)|node-datachannel(?:-|$)|@node-datachannel\/)/;

function runtimePackageName(entry) {
  return /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(entry)?.[1];
}

/** electron-builder 的 Arch 枚举是数字（见 builder-util），产物依赖名需要架构字符串。 */
const PACKAGED_ARCH_NAMES = {
  0: "ia32",
  1: "x64",
  2: "armv7l",
  3: "arm64",
  4: "universal",
};

function packagedArchName(arch) {
  const name = PACKAGED_ARCH_NAMES[arch];
  if (!name) throw new Error(`未知的打包架构：${arch}`);
  return name;
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/** Windows 安装包必须包含可运行的 CLI bundle、目标架构原生依赖与 Profile shim。 */
async function auditWindowsCli(context, resourcesDir, violations) {
  if (!(await pathExists(join(resourcesDir, "cli", "main.mjs")))) {
    violations.push("安装包缺少 CLI bundle：resources/cli/main.mjs");
  }
  // CLI bundle 在 Electron Node 模式下运行，原生依赖必须能沿 resources/cli/node_modules 解析；
  // electron-builder 不会随主 bundle 自动复制 from 根目录的 node_modules。
  const arch = packagedArchName(context.arch);
  const cliNativeDependencies = [
    "@napi-rs/keyring",
    "node-datachannel",
    `@napi-rs/keyring-win32-${arch}-msvc`,
    `@node-datachannel/win32-${arch}-msvc`,
  ];
  for (const dependency of cliNativeDependencies) {
    if (!(await pathExists(join(resourcesDir, "cli", "node_modules", dependency)))) {
      violations.push(`CLI 安装包缺少原生依赖：resources/cli/node_modules/${dependency}`);
    }
  }
  const executableName = context.packager.appInfo.productFilename;
  const shimPath = join(context.appOutDir, "answra.cmd");
  if (await pathExists(shimPath)) {
    const shim = await readFile(shimPath, "utf8");
    const expectedExecutable = `"%~dp0${executableName}.exe"`;
    if (!shim.includes(expectedExecutable)) {
      violations.push(`Windows CLI shim 未指向安装后的可执行文件：期望 ${expectedExecutable}`);
    }
  } else {
    violations.push("Windows 安装包缺少 CLI shim：answra.cmd");
  }
  if (!(await pathExists(join(context.appOutDir, `${executableName}.exe`)))) {
    violations.push(`Windows 安装包缺少主程序：${executableName}.exe`);
  }
}

/** macOS 安装包不提供 CLI 终端入口，因此不得携带 CLI 资源或 Windows shim。 */
async function auditMacosWithoutCli(context, resourcesDir, violations) {
  if (await pathExists(join(resourcesDir, "cli"))) {
    violations.push("macOS 安装包不应包含 CLI 资源：resources/cli");
  }
  const shimCandidates = [
    join(dirname(resourcesDir), "answra.cmd"),
    join(context.appOutDir, "answra.cmd"),
  ];
  for (const shimPath of shimCandidates) {
    if (await pathExists(shimPath)) {
      violations.push(`macOS 安装包不应包含 Windows CLI shim：${shimPath}`);
    }
  }
}

/** Verify the actual Electron app directory after electron-builder has assembled it. */
module.exports = async function auditPackagedApp(context) {
  const manifest = JSON.parse(await readFile("out/release-manifest.json", "utf8"));
  const resourcesDir =
    context.electronPlatformName === "darwin"
      ? join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents",
          "Resources",
        )
      : join(context.appOutDir, "resources");
  const archivePath = join(resourcesDir, "app.asar");
  const archiveEntries = listPackage(archivePath, { isPack: false });
  const normalizedEntries = archiveEntries.map((entry) => entry.replaceAll("\\", "/"));
  const violations = [];

  const packagedManifest = JSON.parse(
    extractFile(archivePath, "out/release-manifest.json").toString("utf8"),
  );
  if (JSON.stringify(packagedManifest) !== JSON.stringify(manifest)) {
    violations.push("app.asar 中的 ReleaseManifest 与构建 Profile 不一致");
  }
  const bundledRuntimePackages = new Set();
  for (const entry of normalizedEntries) {
    if (manifest.profile === "answer" && /(^|\/)node_modules\/sherpa-onnx[^/]*\//i.test(entry)) {
      violations.push(`answer 安装包包含面试原生依赖：${entry}`);
    }
    const packageName = runtimePackageName(entry);
    if (!packageName) continue;
    if (nativeRuntimePackages.test(packageName)) continue;
    if (
      bundledOnlyPackages.has(packageName) ||
      bundledOnlyScopes.some((scope) => packageName.startsWith(scope)) ||
      bundledOnlyPrefixes.some((prefix) => packageName.startsWith(prefix))
    ) {
      bundledRuntimePackages.add(packageName);
    }
  }
  for (const packageName of bundledRuntimePackages) {
    violations.push(`app.asar 包含已由 bundle 覆盖的运行时依赖：${packageName}`);
  }

  for (const dependency of ["@napi-rs/keyring", "node-datachannel"]) {
    try {
      await stat(join(resourcesDir, "app.asar.unpacked", "node_modules", dependency));
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        violations.push(`安装包缺少 unpacked 原生依赖：${dependency}`);
        continue;
      }
      throw error;
    }
  }

  if (context.electronPlatformName === "win32") {
    await auditWindowsCli(context, resourcesDir, violations);
  } else if (context.electronPlatformName === "darwin") {
    await auditMacosWithoutCli(context, resourcesDir, violations);
  }

  for (const resource of ["vad", "asr"]) {
    if (manifest.profile === "answer") {
      try {
        await stat(join(resourcesDir, resource));
        violations.push(`answer 安装包包含面试模型资源：${resource}`);
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          continue;
        }
        throw error;
      }
    } else {
      try {
        await stat(join(resourcesDir, resource, "manifest.json"));
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          violations.push(`full 安装包缺少面试运行资源：${resource}`);
          continue;
        }
        throw error;
      }
    }
  }
  if (manifest.profile === "full") {
    // 平台二进制是 sherpa-onnx-node 的可选依赖，pnpm 只装宿主平台那一份；
    // 跨架构构建必须在对应架构的 runner 上跑，这里按实际打包目标校验。
    const nativeDependencies = ["sherpa-onnx-node"];
    if (context.electronPlatformName === "win32") {
      nativeDependencies.push("sherpa-onnx-win-x64");
    } else if (context.electronPlatformName === "darwin") {
      nativeDependencies.push(`sherpa-onnx-darwin-${packagedArchName(context.arch)}`);
    }
    for (const dependency of nativeDependencies) {
      try {
        await stat(join(resourcesDir, "app.asar.unpacked", "node_modules", dependency));
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          violations.push(`full 安装包缺少面试原生依赖：${dependency}`);
          continue;
        }
        throw error;
      }
    }
  }

  if (violations.length > 0) throw new Error(`最终安装目录审计失败：\n${violations.join("\n")}`);
  console.log(`✓ ${manifest.profile} 最终 app.asar 与 resources 审计通过`);
};
