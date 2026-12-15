import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Windows installer NSIS customization", () => {
  it("wires build/installer.nsh into the shared NSIS configuration", async () => {
    const packageJson = JSON.parse(await readFile("package.json", "utf8"));
    expect(packageJson.build.nsis.include).toBe("build/installer.nsh");
  });

  it("adds the install directory to PATH on install and removes it on uninstall", async () => {
    const script = await readFile("build/installer.nsh", "utf8");

    // NSIS 默认按 ACP 读取 .nsh；含非 ASCII 字符会直接编译失败。
    expect(script).toMatch(/^[\t\n\r -~]*$/);
    expect(script).toContain("!macro customInstall");
    expect(script).toContain("!macro customUnInstall");
    expect(script).toContain(`${"$"}{WordAdd} "$0" ";" "+$INSTDIR" $1`);
    expect(script).toContain(`${"$"}{un.WordAdd} "$0" ";" "-$INSTDIR" $1`);
    expect(script).toContain("WriteRegExpandStr HKCU");
    expect(script).toContain("WriteRegExpandStr HKLM");
    expect(script).toContain(`${"$"}{WM_SETTINGCHANGE}`);
  });
});
