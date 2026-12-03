/**
 * 内置 skill 的发布前校验：用运行时同一个扫描器读 `packages/skills`。
 * 任何会被运行时静默跳过的内容（缺 frontmatter/description、超大、重名、名称漂移）都在这里失败。
 */
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { SKILL_CONTENT_MAX_CHARS, SKILL_DESCRIPTION_MAX_CHARS, scanSkills } from "@answra/agent";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const PACKAGE_ROOT = path.dirname(require.resolve("@answra/skills/package.json"));

/** 内置 skill 的目录名就是索引里对模型可见的 name。 */
async function bundledSkillDirectories(): Promise<readonly string[]> {
  const entries = await readdir(PACKAGE_ROOT, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function scanBundledSkills(warnings: string[] = []) {
  return scanSkills({ builtin: PACKAGE_ROOT, user: null, workspaceRoot: null }, (message) =>
    warnings.push(message),
  );
}

describe("@answra/skills bundled content", () => {
  it("indexes every bundled skill directory without scan warnings", async () => {
    const directories = await bundledSkillDirectories();
    const warnings: string[] = [];
    const catalog = await scanBundledSkills(warnings);

    expect(warnings).toEqual([]);
    expect(catalog.list().map((skill) => skill.name)).toEqual(directories);
    for (const skill of catalog.list()) {
      expect(skill.source).toBe("builtin");
      expect(path.basename(skill.directory)).toBe(skill.name);
      expect(skill.content.trim().length).toBeGreaterThan(0);
    }
  });

  it("keeps descriptions and bodies inside the budget the runtime renders", async () => {
    const catalog = await scanBundledSkills();

    for (const skill of catalog.list()) {
      expect(skill.description.length).toBeLessThanOrEqual(SKILL_DESCRIPTION_MAX_CHARS);
      expect(skill.content.length).toBeLessThanOrEqual(SKILL_CONTENT_MAX_CHARS);
    }
  });
});
