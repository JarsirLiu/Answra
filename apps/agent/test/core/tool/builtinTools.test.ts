import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createBuiltinToolRegistry,
  type ToolContext,
  ToolExecutionContractError,
  type ToolSessionContext,
  toolId,
} from "../../../src/core/tool";
import { formatGrepOutput } from "../../../src/core/tool/builtin/grep/output";
import { executeGrep } from "../../../src/core/tool/builtin/grep/tool";
import { formatReadOutput } from "../../../src/core/tool/builtin/read/output";
import { executeRead, readTool } from "../../../src/core/tool/builtin/read/tool";
import {
  EDIT_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  READ_TOOL_NAME,
  RUN_COMMAND_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from "../../../src/core/tool/names";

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

function sessionContext(
  workspaceRoot: string | null,
  signal: AbortSignal = new AbortController().signal,
): ToolSessionContext {
  return { signal, workspaceRoot, runId: "run-1", sessionId: "session-1" };
}

async function captureError(action: () => Promise<unknown>): Promise<Error> {
  try {
    await action();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the action to reject");
}

describe("builtin workspace tools", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  it("exposes only authorized builtin tools with their registered model names", () => {
    const registry = createBuiltinToolRegistry();
    const tools = registry.authorize({ tools: [toolId("workspace.read")] }, sessionContext(null));

    expect(registry.list().map(({ id, metadata }) => [id, metadata.name])).toEqual([
      ["workspace.read", READ_TOOL_NAME],
      ["workspace.glob", GLOB_TOOL_NAME],
      ["workspace.grep", GREP_TOOL_NAME],
      ["workspace.edit", EDIT_TOOL_NAME],
      ["workspace.run-command", RUN_COMMAND_TOOL_NAME],
      ["web.search", WEB_SEARCH_TOOL_NAME],
      ["web.fetch", WEB_FETCH_TOOL_NAME],
    ]);
    expect(Object.keys(tools)).toEqual([READ_TOOL_NAME]);
  });

  it("reads bounded line ranges and searches matching content inside the Agent process", async () => {
    const root = await createRoot();
    await fs.mkdir(path.join(root, "notes"));
    await fs.writeFile(
      path.join(root, "notes", "plan.md"),
      "Review\nAgent foundation\nDone",
      "utf8",
    );
    await fs.mkdir(path.join(root, ".private"));
    await fs.writeFile(path.join(root, ".private", "hidden.md"), "Agent secret", "utf8");
    const toolContext = context(root);
    const readResult = await executeRead(toolContext, {
      file_path: "notes/plan.md",
      offset: 2,
      limit: 1,
    });
    const grepResult = await executeGrep(toolContext, {
      pattern: "Agent",
      output_mode: "content",
    });

    expect(readResult).toMatchObject({
      type: "text",
      numLines: 1,
      startLine: 2,
      totalLines: 3,
      truncated: false,
    });
    expect(formatReadOutput(readResult)).toContain("2\tAgent foundation");
    expect(formatGrepOutput(grepResult)).toContain("notes/plan.md:2:Agent foundation");
    expect(formatGrepOutput(grepResult)).toContain(".private/hidden.md:1:Agent secret");
  });

  it("reads empty files, extensionless files, absolute paths, and past-end offsets", async () => {
    const root = await createRoot();
    await fs.mkdir(path.join(root, "notes"));
    await fs.writeFile(path.join(root, "notes", "plan.md"), "Review\nAgent foundation\nDone");
    await fs.writeFile(path.join(root, "Dockerfile"), "FROM node");
    await fs.writeFile(path.join(root, "empty.md"), "");
    const toolContext = context(root);

    const absolute = await executeRead(toolContext, {
      file_path: path.join(root, "notes", "plan.md"),
    });
    expect(absolute).toMatchObject({ type: "text", filePath: path.join(root, "notes", "plan.md") });
    expect(formatReadOutput(absolute)).toContain("1\tReview");

    const extensionless = await executeRead(toolContext, { file_path: "Dockerfile" });
    expect(formatReadOutput(extensionless)).toContain("1\tFROM node");

    const empty = await executeRead(toolContext, { file_path: "empty.md" });
    expect(empty).toMatchObject({ type: "text", content: "", numLines: 0, totalLines: 0 });
    expect(formatReadOutput(empty)).toContain("内容为空");

    const pastEnd = await executeRead(toolContext, { file_path: "notes/plan.md", offset: 99 });
    expect(pastEnd).toMatchObject({ type: "text", content: "", totalLines: 3 });
    expect(formatReadOutput(pastEnd)).toContain("文件只有 3 行");
  });

  it("returns a short file whole and pages a long file by bytes", async () => {
    const root = await createRoot();
    await fs.writeFile(
      path.join(root, "full.md"),
      Array.from({ length: 20 }, () => "x".repeat(20)).join("\n"),
    );
    await fs.writeFile(
      path.join(root, "large.md"),
      Array.from({ length: 6_000 }, () => "x".repeat(20)).join("\n"),
    );

    const full = await executeRead(context(root), { file_path: "full.md" });
    expect(full).toMatchObject({ type: "text", numLines: 20, truncated: false });

    const large = await executeRead(context(root), { file_path: "large.md" });
    expect(large).toMatchObject({ type: "text", truncated: true });
    const modelContent = formatReadOutput(large);
    expect(modelContent).toContain("offset=");
    expect(Buffer.byteLength(modelContent, "utf8")).toBeLessThanOrEqual(16 * 1024);
  });

  it("clips a single over-budget line and says so instead of inventing an offset", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "single-line.md"), "x".repeat(100_000));
    const result = await executeRead(context(root), { file_path: "single-line.md" });
    const modelContent = formatReadOutput(result);

    expect(result).toMatchObject({ type: "text", truncated: true, numLines: 1 });
    expect(modelContent).toContain("行本身超过单页上限");
    expect(modelContent).not.toContain("offset=");
  });

  it("pages files above the old 256 KiB cap instead of failing", async () => {
    const root = await createRoot();
    const largeLines = Array.from({ length: 30_000 }, () => "x".repeat(10)).join("\n");
    await fs.writeFile(path.join(root, "too-large.md"), largeLines);

    await expect(executeRead(context(root), { file_path: "too-large.md" })).resolves.toMatchObject({
      type: "text",
      truncated: true,
    });
    await expect(
      executeRead(context(root), { file_path: "too-large.md", limit: 1 }),
    ).resolves.toMatchObject({ type: "text", numLines: 1, content: "x".repeat(10) });
  });

  it("returns the file again when the same path is read twice", async () => {
    const root = await createRoot();
    const filePath = path.join(root, "state.md");
    await fs.writeFile(filePath, "first");
    const toolContext = context(root);

    const first = await executeRead(toolContext, { file_path: "state.md" });
    const second = await executeRead(toolContext, { file_path: "state.md" });

    expect(first).toMatchObject({ type: "text", content: "first" });
    expect(second).toEqual(first);

    await fs.writeFile(filePath, "second-change");
    await expect(executeRead(toolContext, { file_path: "state.md" })).resolves.toMatchObject({
      type: "text",
      content: "second-change",
    });
  });

  it("suggests a similar filename when the requested file is missing", async () => {
    const root = await createRoot();
    await fs.mkdir(path.join(root, "notes"));
    await fs.writeFile(path.join(root, "notes", "plan.md"), "content");

    await expect(executeRead(context(root), { file_path: "notes/plan.txt" })).rejects.toThrow(
      "是否想找 notes/plan.md",
    );
  });

  it("decodes UTF-16 text with a BOM", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "utf16.md"), Buffer.from("\uFEFFHello\n中文", "utf16le"));

    const result = await executeRead(context(root), { file_path: "utf16.md" });
    const modelContent = formatReadOutput(result);

    expect(modelContent).toContain("Hello");
    expect(modelContent).toContain("中文");
  });

  it("reports large binary files as binary instead of too large", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "project.opf"), Buffer.alloc(300 * 1024, 0));

    const whole = await captureError(() =>
      executeRead(context(root), { file_path: "project.opf" }),
    );
    expect(whole.message).toContain("二进制内容");
    expect(whole.message).not.toContain("超过单次读取上限");
    expect(whole.message).not.toContain("Grep");
    expect(whole.message).toContain("只支持纯文本");
    expect(whole.message).toContain("offset/limit");

    const ranged = await captureError(() =>
      executeRead(context(root), { file_path: "project.opf", offset: 1, limit: 10 }),
    );
    expect(ranged.message).toContain("二进制内容");
  });

  it("states the supported input whitelist and that retrying is futile", () => {
    const description = readTool.metadata.description;
    expect(description).toContain("Supported inputs");
    expect(description).toContain("Not supported");
    expect(description).toContain(".opf");
    expect(description).toContain("do not dump raw bytes");
  });

  it("rejects a small UTF-8 BOM file whose body is binary", async () => {
    const root = await createRoot();
    await fs.writeFile(
      path.join(root, "bom.bin"),
      Buffer.from([0xef, 0xbb, 0xbf, 0x41, 0x00, 0x42]),
    );

    await expect(executeRead(context(root), { file_path: "bom.bin" })).rejects.toThrow(
      "二进制内容",
    );
  });

  it("pages a large text file instead of rejecting it", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "large.txt"), "line\n".repeat(80_000));

    await expect(executeRead(context(root), { file_path: "large.txt" })).resolves.toMatchObject({
      type: "text",
      truncated: true,
    });
  });

  it("allows reads and searches outside the workspace while keeping VCS and binary guards", async () => {
    const root = await createRoot();
    const outside = await createRoot();
    const outsideFile = path.join(outside, "secret.md");
    await fs.writeFile(outsideFile, "secret", "utf8");
    await fs.symlink(outside, path.join(root, "escape"), "junction");
    await fs.writeFile(path.join(root, "document.bin"), Buffer.from([0, 1, 2]));
    await fs.mkdir(path.join(root, ".private"));
    await fs.writeFile(path.join(root, ".private", "hidden.md"), "secret");
    await fs.mkdir(path.join(root, ".git"));
    await fs.writeFile(path.join(root, ".git", "config"), "secret");
    await fs.writeFile(path.join(root, ".env"), "SECRET=1");
    const controller = new AbortController();
    const toolContext = context(root, controller.signal);

    await expect(
      executeRead(toolContext, { file_path: path.relative(root, outsideFile) }),
    ).resolves.toMatchObject({ type: "text", content: "secret" });
    await expect(
      executeRead(toolContext, { file_path: "escape/secret.md" }),
    ).resolves.toMatchObject({
      type: "text",
      content: "secret",
    });
    await expect(executeRead(toolContext, { file_path: outsideFile })).resolves.toMatchObject({
      type: "text",
      content: "secret",
    });
    await expect(executeRead(toolContext, { file_path: "document.bin" })).rejects.toThrow("UTF-8");
    await expect(executeRead(toolContext, { file_path: ".git/config" })).rejects.toThrow("版本库");
    await expect(executeRead(toolContext, { file_path: ".env" })).resolves.toMatchObject({
      type: "text",
      content: "SECRET=1",
    });

    const workspaceSearch = await executeGrep(toolContext, { pattern: "secret" });
    expect(formatGrepOutput(workspaceSearch)).toContain(".private/hidden.md");
    expect(formatGrepOutput(workspaceSearch)).not.toContain(".git/config");

    const outsideSearch = await executeGrep(toolContext, {
      pattern: "secret",
      path: outside,
      output_mode: "content",
    });
    expect(formatGrepOutput(outsideSearch)).toContain(
      `${outsideFile.split(path.sep).join("/")}:1:secret`,
    );

    await expect(executeGrep(toolContext, { pattern: "[" })).rejects.toThrow("regex parse error");
    controller.abort();
    await expect(executeRead(toolContext, { file_path: "document.bin" })).rejects.toThrow("取消");
  });

  it("requires absolute paths when no workspace is selected", async () => {
    const root = await createRoot();
    const file = path.join(root, "secret.md");
    await fs.writeFile(file, "secret", "utf8");

    await expect(executeRead(context(null), { file_path: file })).resolves.toMatchObject({
      type: "text",
      content: "secret",
    });
    await expect(executeRead(context(null), { file_path: "secret.md" })).rejects.toThrow(
      "绝对路径",
    );
    expect(
      formatGrepOutput(
        await executeGrep(context(null), {
          pattern: "secret",
          path: file,
          output_mode: "content",
        }),
      ),
    ).toContain(`${file.split(path.sep).join("/")}:1:secret`);
    await expect(executeGrep(context(null), { pattern: "secret" })).rejects.toThrow("绝对路径");
  });

  it("exposes structured outputs for the UI and only forwards the executor's model text", () => {
    const registry = createBuiltinToolRegistry();
    const tools = registry.authorize(
      {
        tools: [
          toolId("workspace.read"),
          toolId("workspace.grep"),
          toolId("workspace.edit"),
          toolId("workspace.run-command"),
        ],
      },
      sessionContext(null),
    );

    expect(registry.list().every((entry) => entry.exposeOutput === true)).toBe(true);

    // 模型文本是执行器给出的 `modelContent`；各工具的格式化细节由各自的 output 测试覆盖。
    expect(
      tools.Read?.toModelOutput?.({
        toolCallId: "read",
        input: {},
        output: {
          success: true,
          output: { type: "text", filePath: "a.ts", content: "hello" },
          modelContent: "1\thello",
        },
      }),
    ).toEqual({ type: "text", value: "1\thello" });

    // 裸结构化输出没有经过结果预算，必须失败而不是在这里二次推导。
    expect(() =>
      tools.Grep?.toModelOutput?.({
        toolCallId: "grep",
        input: {},
        output: { type: "files_with_matches", files: ["a.ts"], truncated: false },
      }),
    ).toThrow(ToolExecutionContractError);
  });

  async function createRoot(): Promise<string> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "answra-agent-tools-")));
    roots.push(root);
    return root;
  }
});
