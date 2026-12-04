/** 内置 browser-skill 必须能被宿主注入的内置根目录扫到，并进入模型索引。 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createLazySkillCatalog } from "../../../src/core/skill/catalog";
import type { SkillRoots } from "../../../src/core/skill/contracts";
import { renderSkillIndex } from "../../../src/core/skill/guidance";

const BUILTIN_ROOT = fileURLToPath(new URL("../../../../../packages/skills", import.meta.url));
const roots: SkillRoots = { builtin: BUILTIN_ROOT, user: null, workspaceRoot: null };

describe("built-in browser-skill", () => {
  it("is discovered from the built-in skill root", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const names = catalog.catalog.list().map((skill) => skill.name);
    expect(names).toContain("browser-skill");
    catalog.dispose();
  });

  it("enters the rendered index without any per-profile allowlist", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    expect(renderSkillIndex(catalog.catalog.list())).toContain("<name>browser-skill</name>");
    catalog.dispose();
  });

  it("describes browser-operation scenarios and does not exclude the CLI", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const skill = catalog.catalog.find("browser-skill");
    if (!skill) throw new Error("browser-skill not found");
    expect(skill.description).toContain("操作浏览器");
    expect(skill.description).toContain("用户自己的真实");
    expect(skill.description).toContain("WebSearch");
    expect(skill.description).toContain("BrowserUse");
    expect(skill.description).toContain("安装");
    expect(skill.description).not.toContain("CLI 公开网页用 WebFetch/WebSearch，不走本 skill");
    catalog.dispose();
  });

  it("checks the known install path before reinstalling bsk", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const skill = catalog.catalog.find("browser-skill");
    if (!skill) throw new Error("browser-skill not found");
    expect(skill.content).toContain("LOCALAPPDATA");
    expect(skill.content).toContain("$HOME/.local/bin/bsk");
    expect(skill.content).toContain("不要用裸");
    catalog.dispose();
  });

  it("keeps its references inside the skill directory", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const skill = catalog.catalog.list().find((item) => item.name === "browser-skill");
    expect(skill).toBeDefined();
    expect(skill?.content).toContain("references/install.md");
    expect(path.basename(skill?.directory ?? "")).toBe("browser-skill");
    catalog.dispose();
  });

  it("keeps every local markdown link resolvable", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const skill = catalog.catalog.list().find((item) => item.name === "browser-skill");
    if (!skill) throw new Error("browser-skill not found");
    const referenceDir = path.join(skill.directory, "references");
    const files = [
      path.join(skill.directory, "SKILL.md"),
      ...(await fs.readdir(referenceDir)).map((name) => path.join(referenceDir, name)),
    ];
    let checked = 0;
    for (const file of files) {
      const content = await fs.readFile(file, "utf8");
      for (const match of content.matchAll(/\]\(\.\/([^)]+)\)/g)) {
        const target = match[1]?.split("#")[0];
        if (!target) continue;
        await expect(fs.access(path.resolve(path.dirname(file), target))).resolves.toBeUndefined();
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
    catalog.dispose();
  });
});
