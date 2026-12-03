import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startCodingHost } from "../../src/coding/host";

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "answra-coding-host-"));
  tempRoots.push(root);
  return root;
}

async function writeSkill(workspaceRoot: string, name: string, description: string): Promise<void> {
  const skillDir = path.join(workspaceRoot, ".agents", "skills", name);
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    path.join(skillDir, "SKILL.md"),
    ["---", `name: ${name}`, `description: ${description}`, "---", "", "正文"].join("\n"),
    "utf8",
  );
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("coding host skill catalog", () => {
  it("exposes every scanned workspace skill through listSkills", async () => {
    const workspaceRoot = await makeRoot();
    await writeSkill(workspaceRoot, "answra-code", "工程规范");
    await writeSkill(workspaceRoot, "lark-approval", "飞书审批");
    const host = startCodingHost({
      workspaceRoot,
      skillRoots: { builtin: null, user: null, workspaceRoot },
    });

    // 扫描到即对宿主可见；没有白名单，按名称排序。
    await expect(host.listSkills()).resolves.toEqual([
      {
        name: "answra-code",
        description: "工程规范",
        source: "workspace",
        directory: expect.any(String),
        content: expect.stringContaining("正文"),
      },
      {
        name: "lark-approval",
        description: "飞书审批",
        source: "workspace",
        directory: expect.any(String),
        content: expect.stringContaining("正文"),
      },
    ]);

    host.dispose();
  });

  it("returns an empty catalog when the host was started without skill roots", async () => {
    const host = startCodingHost({});

    await expect(host.listSkills()).resolves.toEqual([]);
    await expect(host.refreshSkills()).resolves.toEqual({
      skills: [],
      changed: false,
      added: [],
      removed: [],
      updated: [],
      warnings: [],
    });

    host.dispose();
  });

  it("rescans the workspace and reports added skills without recreating the host", async () => {
    const workspaceRoot = await makeRoot();
    await writeSkill(workspaceRoot, "first", "第一个 skill");
    const host = startCodingHost({
      workspaceRoot,
      skillRoots: { builtin: null, user: null, workspaceRoot },
    });
    await host.listSkills();

    await writeSkill(workspaceRoot, "second", "新增的 skill");
    const result = await host.refreshSkills();

    expect(result.changed).toBe(true);
    expect(result.added).toEqual(["second"]);
    await expect(host.listSkills()).resolves.toEqual([
      expect.objectContaining({ name: "first", description: "第一个 skill" }),
      expect.objectContaining({ name: "second", description: "新增的 skill" }),
    ]);

    host.dispose();
  });
});
