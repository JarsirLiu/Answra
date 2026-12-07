import { existsSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { build } from "esbuild";

const appRoot = path.resolve(import.meta.dirname, "..");
const outDir = path.join(appRoot, "dist");
const outfile = path.join(outDir, "main.mjs");
const require = createRequire(import.meta.url);
/** photon 是 agent 的依赖，从 agent 包解析，避免 CLI 重复声明。 */
const agentRequire = createRequire(path.join(appRoot, "../agent/package.json"));

await rm(outDir, { recursive: true, force: true });
await build({
  absWorkingDir: appRoot,
  entryPoints: ["src/main.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["@napi-rs/keyring", "node-datachannel"],
  // 运行时下限跟桌面端 Electron 35 内嵌的 Node 22.14 对齐，便于安装包复用同一 Electron。
  target: "node22.14",
  alias: {
    "react-devtools-core": path.join(appRoot, "scripts/react-devtools-stub.mjs"),
  },
  banner: {
    // ESM 产物没有 CJS 全局量：photon 的 wasm 定位依赖 `__dirname`，必须在这里补齐。
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      'import { fileURLToPath as __fileURLToPath } from "node:url";',
      'import { dirname as __pathDirname } from "node:path";',
      "const require = __createRequire(import.meta.url);",
      "const __dirname = __pathDirname(__fileURLToPath(import.meta.url));",
    ].join("\n"),
  },
  sourcemap: false,
  legalComments: "eof",
  logLevel: "info",
});

await copyNativePackages();
await copyBuiltinSkills();
await copyBundleWasm(outfile);
if (process.platform !== "win32") await chmod(outfile, 0o755);

/** 内置 skill 是纯内容包，整目录复制到 dist/skills，运行期由宿主解析后注入 agent。 */
async function copyBuiltinSkills() {
  const skillsRoot = findPackageRoot(require.resolve("@answra/skills/package.json"));
  const destination = path.join(outDir, "skills");
  await cp(skillsRoot, destination, {
    recursive: true,
    dereference: true,
    // 复制内容本身，不复制包清单与说明文件。
    filter: (source) => path.basename(source) !== "package.json",
  });
}

/**
 * photon 的 CJS 入口按 `__dirname + photon_rs_bg.wasm` 读 wasm，bundle 不内联二进制，
 * 因此引用了它的产物必须在同目录放一份 wasm。按产物内容判断，新增入口不会漏配。
 */
async function copyBundleWasm(bundleFile) {
  const bundle = await readFile(bundleFile, "utf8");
  if (!bundle.includes("photon_rs_bg.wasm")) return;
  const wasm = agentRequire.resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm");
  await copyFile(wasm, path.join(path.dirname(bundleFile), path.basename(wasm)));
}

async function copyNativePackages() {
  await copyNativePackage("@napi-rs/keyring");
  await copyNativePackage("node-datachannel");
}

/**
 * 原生包不能被 esbuild 打进 bundle：复制包本身、当前平台可解析的可选二进制
 * 以及普通依赖，保持 pnpm 的隔离布局在发布目录仍然成立。
 */
async function copyNativePackage(name) {
  const entry = require.resolve(name);
  const packageRoot = findPackageRoot(entry);
  const manifestPath = path.join(packageRoot, "package.json");
  const packageRequire = createRequire(manifestPath);
  const manifest = packageRequire(manifestPath);
  const packageNames = [
    name,
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ];

  for (const packageName of packageNames) {
    let resolvedEntry;
    try {
      resolvedEntry = packageRequire.resolve(packageName);
    } catch {
      continue;
    }
    const sourceRoot = findPackageRoot(resolvedEntry);
    const destination = path.join(outDir, "node_modules", packageName);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(sourceRoot, destination, { recursive: true, dereference: true });
  }
}

function findPackageRoot(entry) {
  let directory = path.dirname(entry);
  while (directory !== path.dirname(directory)) {
    if (existsSync(path.join(directory, "package.json"))) return directory;
    directory = path.dirname(directory);
  }
  throw new Error(`could not find package root for ${entry}`);
}
