import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  applyCliPackaging,
  CLI_NODE_MODULES_RESOURCE,
  CLI_RESOURCE,
  resolvePackagingPlatform,
  resolveWindowsExecutableName,
  windowsCliShimContent,
} from "../scripts/cli-packaging.mjs";
import { applyReleaseBuilder } from "../scripts/electron-builder-config.mjs";
import { resolveReleaseProfile } from "../scripts/release-profile.mjs";

describe("CLI packaging", () => {
  it("adds the CLI bundle and generated Windows shim to both Windows release profiles", () => {
    const answer = {
      extraResources: [{ from: "resources/vad", to: "vad", filter: ["**/*"] }],
      extraFiles: [],
    };
    applyCliPackaging(answer, { platform: "win32", windowsShimSource: "shim-answer.cmd" });
    expect(answer.extraResources).toContainEqual(CLI_RESOURCE);
    expect(answer.extraResources).toContainEqual(CLI_NODE_MODULES_RESOURCE);
    expect(CLI_NODE_MODULES_RESOURCE.from).toBe("../cli/dist/node_modules");
    expect(CLI_NODE_MODULES_RESOURCE.to).toBe("cli/node_modules");
    expect(answer.extraFiles).toEqual([{ from: "shim-answer.cmd", to: "answra.cmd" }]);

    const full = { extraResources: [] };
    applyCliPackaging(full, { platform: "win32", windowsShimSource: "shim-full.cmd" });
    expect(full.extraResources).toEqual([CLI_RESOURCE, CLI_NODE_MODULES_RESOURCE]);
    expect(full.extraFiles).toEqual([{ from: "shim-full.cmd", to: "answra.cmd" }]);
  });

  it("leaves macOS configs without CLI resources or Windows shim", () => {
    const existing = [{ from: "resources/vad", to: "vad" }];
    const answer = { extraResources: existing, extraFiles: [] };
    applyCliPackaging(answer, { platform: "darwin" });
    expect(answer.extraResources).toBe(existing);
    expect(answer.extraFiles).toEqual([]);

    const full = { extraResources: [] };
    applyCliPackaging(full, { platform: "darwin" });
    expect(full).toEqual({ extraResources: [] });
  });

  it("requires an explicit supported packaging platform", () => {
    expect(resolvePackagingPlatform(["--platform=win32"])).toBe("win32");
    expect(resolvePackagingPlatform(["--profile=answer", "--platform=darwin"])).toBe("darwin");
    expect(() => resolvePackagingPlatform([])).toThrow();
    expect(() => resolvePackagingPlatform(["--platform=linux"])).toThrow();
    expect(() => resolvePackagingPlatform(["--platform=win32", "--platform=darwin"])).toThrow();
    expect(() => applyCliPackaging({}, { platform: "win32" })).toThrow();
    expect(() => applyCliPackaging({}, { platform: "linux" })).toThrow();
  });

  it("keeps the shim pointed at the installed Electron and CLI resource", () => {
    const shim = windowsCliShimContent("Answra");
    expect(shim).toContain('set "ELECTRON_RUN_AS_NODE=1"');
    expect(shim).toContain('"%~dp0Answra.exe"');
    expect(shim).toContain('"%~dp0resources\\cli\\main.mjs"');
  });

  it("uses each profile's actual Windows executable name", async () => {
    const packageJson = JSON.parse(await readFile("package.json", "utf8"));
    const executableNames: Record<string, string> = {};
    for (const profile of ["answer", "full"]) {
      const { builder } = await resolveReleaseProfile([`--profile=${profile}`]);
      const config = applyReleaseBuilder(structuredClone(packageJson.build), builder);
      executableNames[profile] = resolveWindowsExecutableName(config);
    }
    expect(executableNames).toEqual({ answer: "Answra", full: "Answra Internal" });
    expect(windowsCliShimContent(executableNames.full)).toContain('"%~dp0Answra Internal.exe"');
  });
});
