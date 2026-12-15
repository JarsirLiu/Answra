import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  applyCliPackaging,
  resolvePackagingPlatform,
  resolveWindowsExecutableName,
  windowsCliShimContent,
} from "./cli-packaging.mjs";
import { applyReleaseBuilder } from "./electron-builder-config.mjs";
import { resolveReleaseProfile } from "./release-profile.mjs";

const platform = resolvePackagingPlatform(process.argv.slice(2));
const { manifest, builder } = await resolveReleaseProfile();
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const config = applyReleaseBuilder(structuredClone(packageJson.build), builder);
config.afterPack = resolve("scripts/after-pack.cjs");

const outputDirectory = resolve(`.release-audit/${manifest.profile}`);
await mkdir(outputDirectory, { recursive: true });
const shimPath = resolve(outputDirectory, "answra.cmd");
if (platform === "win32") {
  await writeFile(shimPath, windowsCliShimContent(resolveWindowsExecutableName(config)));
  applyCliPackaging(config, { platform, windowsShimSource: shimPath });
} else {
  await rm(shimPath, { force: true });
  applyCliPackaging(config, { platform });
}

const outputPath = `.release-audit/${manifest.profile}/electron-builder.json`;
await writeFile(outputPath, `${JSON.stringify(config, null, 2)}\n`);
console.log(`✓ 已生成 ${manifest.profile} electron-builder 配置：${outputPath}`);
if (platform === "win32") {
  console.log(`✓ 已生成 ${manifest.profile} Windows CLI shim：${shimPath}`);
} else {
  console.log(`✓ ${platform} 安装包不包含 CLI 资源与终端命令`);
}
