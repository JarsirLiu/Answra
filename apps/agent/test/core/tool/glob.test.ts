import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolContext } from "../../../src/core/tool";
import { formatGlobOutput, GLOB_DEFAULT_LIMIT } from "../../../src/core/tool/builtin/glob/output";
import { executeGlob } from "../../../src/core/tool/builtin/glob/tool";

function context(
  workspaceRoot: string | null,
  signal: AbortSignal = new AbortController().signal,
): ToolContext {
  return {
    toolCallId: "tool-call-1",
    signal,
    workspaceRoot,
    runId: "run-1",
    sessionId: "session-1",
  };
}

describe("Glob tool", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  it("lists matching files with forward-slash relative paths, sorted", async () => {
    const root = await createRoot();
    await fs.mkdir(path.join(root, "src", "nested"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "b.ts"), "");
    await fs.writeFile(path.join(root, "src", "nested", "a.ts"), "");
    await fs.writeFile(path.join(root, "src", "notes.md"), "");

    const output = await executeGlob(context(root), { pattern: "**/*.ts" });

    expect(output).toEqual({
      type: "files_with_matches",
      files: ["src/b.ts", "src/nested/a.ts"],
      truncated: false,
    });
    expect(formatGlobOutput(output)).toBe("src/b.ts\nsrc/nested/a.ts");
  });

  it("defaults to the workspace root and accepts a relative or absolute directory", async () => {
    const root = await createRoot();
    await fs.mkdir(path.join(root, "src", "nested"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "nested", "a.ts"), "");

    const relative = await executeGlob(context(root), { pattern: "*.ts", path: "src/nested" });
    const absolute = await executeGlob(context(root), {
      pattern: "*.ts",
      path: path.join(root, "src", "nested"),
    });

    expect(relative.files).toEqual(["src/nested/a.ts"]);
    expect(absolute.files).toEqual(["src/nested/a.ts"]);
  });

  it("returns an empty list and a readable message when nothing matches", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "a.txt"), "");

    const output = await executeGlob(context(root), { pattern: "**/*.ts" });

    expect(output).toEqual({ type: "files_with_matches", files: [], truncated: false });
    expect(formatGlobOutput(output)).toBe("未找到匹配文件");
  });

  it("matches Claude Code by ignoring .gitignore but excluding VCS directories", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, ".gitignore"), "ignored.ts\n");
    await fs.writeFile(path.join(root, "ignored.ts"), "");
    await fs.writeFile(path.join(root, ".env"), "");
    await fs.mkdir(path.join(root, ".git"));
    await fs.writeFile(path.join(root, ".git", "config"), "");

    const output = await executeGlob(context(root), { pattern: "**/*" });

    expect(output.files).toContain(".env");
    expect(output.files).toContain("ignored.ts");
    expect(output.files).not.toContain(".git/config");
  });

  it("caps the result list and marks it truncated", async () => {
    const root = await createRoot();
    for (let index = 0; index <= GLOB_DEFAULT_LIMIT; index += 1) {
      await fs.writeFile(path.join(root, `file-${String(index).padStart(3, "0")}.txt`), "");
    }

    const output = await executeGlob(context(root), { pattern: "*.txt" });

    expect(output.files).toHaveLength(GLOB_DEFAULT_LIMIT);
    expect(output.truncated).toBe(true);
    expect(formatGlobOutput(output).endsWith("[结果达到上限]")).toBe(true);
  });

  it("rejects a file path because path must be a directory", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "a.ts"), "");

    await expect(executeGlob(context(root), { pattern: "*.ts", path: "a.ts" })).rejects.toThrow(
      "Glob 的 path 必须是目录",
    );
  });

  it("reports a missing path", async () => {
    const root = await createRoot();

    await expect(executeGlob(context(root), { pattern: "*.ts", path: "missing" })).rejects.toThrow(
      "路径不存在：missing",
    );
  });

  it("rejects an already-aborted call", async () => {
    const root = await createRoot();
    const controller = new AbortController();
    controller.abort();

    await expect(
      executeGlob(context(root, controller.signal), { pattern: "*.ts" }),
    ).rejects.toThrow("工具调用已取消");
  });

  async function createRoot(): Promise<string> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "answra-glob-")));
    roots.push(root);
    return root;
  }
});
