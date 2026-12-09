import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createInstructionIndex } from "../../../src/core/instruction/catalog";

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "answra-instruction-"));
  tempRoots.push(root);
  return root;
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf8");
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("AGENTS.md index", () => {
  it("indexes project-root-to-workspace files in order without any body", async () => {
    const root = await makeRoot();
    const repo = path.join(root, "repo");
    const workspace = path.join(repo, "packages", "app");
    await fs.mkdir(path.join(repo, ".git"), { recursive: true });
    await fs.mkdir(workspace, { recursive: true });
    await writeFile(path.join(root, "AGENTS.md"), "仓库之外的约定");
    await writeFile(path.join(repo, "AGENTS.md"), "项目根约定");
    await writeFile(path.join(repo, "packages", "AGENTS.md"), "子包约定");
    await writeFile(path.join(workspace, "AGENTS.md"), "工作区约定");

    const index = await createInstructionIndex().load(workspace);

    expect(index.system).toBe(
      [
        "<available_instructions>",
        `  <file path="${path.join(repo, "AGENTS.md")}" />`,
        `  <file path="${path.join(repo, "packages", "AGENTS.md")}" />`,
        `  <file path="${path.join(workspace, "AGENTS.md")}" />`,
        "</available_instructions>",
        "修改文件前先阅读上面列出的 AGENTS.md；其中的项目约定优先于默认习惯。",
      ].join("\n"),
    );
    for (const body of ["项目根约定", "子包约定", "工作区约定", "仓库之外的约定"]) {
      expect(index.system).not.toContain(body);
    }
    expect(index.changed).toEqual([]);
  });

  it("only indexes the workspace itself when no git root exists", async () => {
    const root = await makeRoot();
    const workspace = path.join(root, "workspace");
    await writeFile(path.join(root, "AGENTS.md"), "父目录约定");
    await writeFile(path.join(workspace, "AGENTS.md"), "工作区约定");

    const index = await createInstructionIndex().load(workspace);

    expect(index.system).toContain(`<file path="${path.join(workspace, "AGENTS.md")}" />`);
    expect(index.system).not.toContain(path.join(root, "AGENTS.md"));
  });

  it("returns an empty index when there is no workspace or no AGENTS.md", async () => {
    expect(await createInstructionIndex().load(null)).toEqual({ system: "", changed: [] });

    const workspace = await makeRoot();
    expect(await createInstructionIndex().load(workspace)).toEqual({ system: "", changed: [] });
  });

  it("indexes a file without imposing a size limit", async () => {
    const workspace = await makeRoot();
    await writeFile(path.join(workspace, "AGENTS.md"), "x".repeat(1_000_000));

    const index = await createInstructionIndex().load(workspace);

    expect(index.system).toContain(`<file path="${path.join(workspace, "AGENTS.md")}" />`);
  });

  it("reports a changed file once and stays quiet afterwards", async () => {
    const workspace = await makeRoot();
    const file = path.join(workspace, "AGENTS.md");
    await writeFile(file, "第一版");
    const instructions = createInstructionIndex();

    expect((await instructions.load(workspace)).changed).toEqual([]);

    await writeFile(file, "第二版，内容更长一些");
    expect((await instructions.load(workspace)).changed).toEqual([file]);
    expect((await instructions.load(workspace)).changed).toEqual([]);
  });

  it("drops a removed file from the index without reporting it", async () => {
    const workspace = await makeRoot();
    const file = path.join(workspace, "AGENTS.md");
    await writeFile(file, "约定");
    const instructions = createInstructionIndex();
    await instructions.load(workspace);

    await fs.rm(file);

    expect(await instructions.load(workspace)).toEqual({ system: "", changed: [] });
  });
});
