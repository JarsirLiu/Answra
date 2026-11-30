/** 内置 browser-skill 必须能被宿主注入的内置根目录扫到，并通过四个 profile 的白名单。 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CODING_POLICY as DESKTOP_CODING_POLICY } from "../../../src/bots/coding/policy";
import { BROWSER_CHAT_PROFILE, CHAT_PROFILES } from "../../../src/bots/general/profile";
import { CODING_POLICY as CLI_CODING_POLICY } from "../../../src/coding/policy";
import { createLazySkillCatalog } from "../../../src/core/skill/catalog";
import type { SkillRoots } from "../../../src/core/skill/contracts";
import { selectSkills } from "../../../src/core/skill/guidance";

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

  it("is selected by all four profiles that can reach a shell", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const profiles = [
      CHAT_PROFILES["general-chat"],
      BROWSER_CHAT_PROFILE,
      DESKTOP_CODING_POLICY,
      CLI_CODING_POLICY,
    ];
    for (const profile of profiles) {
      expect(profile.skills).toContain("browser-skill");
      expect(selectSkills(catalog.catalog.list(), profile.skills).map((s) => s.name)).toContain(
        "browser-skill",
      );
    }
    catalog.dispose();
  });

  it("describes browser-operation scenarios and does not exclude the CLI", async () => {
    const catalog = createLazySkillCatalog(roots);
    await catalog.ready();
    const skill = catalog.catalog.find("browser-skill");
    if (!skill) throw new Error("browser-skill not found");
    expect(skill.description).toContain("操作浏览器");
    expect(skill.description).toContain("安装");
    expect(skill.description).not.toContain("CLI 公开网页用 WebFetch/WebSearch，不走本 skill");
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
