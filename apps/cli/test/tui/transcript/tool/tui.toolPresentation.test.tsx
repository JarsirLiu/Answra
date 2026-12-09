import type { ConversationMessagePart } from "@answra/shared";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { Transcript } from "../../../../src/tui/transcript/Transcript";
import { nextFrame } from "../../tuiTestHarness";

describe("TUI tool presentation", () => {
  it("renders Read as a compact summary without file contents", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Read",
                  state: "completed",
                  input: { file_path: "src/a.ts" },
                  output: {
                    type: "text",
                    filePath: "src/a.ts",
                    content: "SECRET_CONTENT",
                    numLines: 42,
                    startLine: 1,
                    totalLines: 42,
                  },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Read(src/a.ts)");
    expect(frame).toContain("Read 42 lines");
    expect(frame).not.toContain("SECRET_CONTENT");
    instance.unmount();
  });

  it("keeps Grep matches collapsed until Ctrl+O expands the tool", async () => {
    const view = {
      lastSeq: 0,
      messages: [
        {
          id: "assistant-1",
          role: "assistant" as const,
          text: "",
          status: "complete" as const,
          images: [],
          parts: [
            {
              id: "tool-1",
              kind: "tool" as const,
              toolCallId: "call-1",
              toolName: "Grep",
              state: "completed" as const,
              input: { pattern: "needle", path: "src" },
              output: {
                type: "content",
                files: [
                  {
                    path: "src/a.ts",
                    lines: [{ lineNumber: 3, text: "needle found", kind: "match" }],
                  },
                ],
                totalMatches: 1,
                shownMatches: 1,
                truncated: false,
                lineNumbers: true,
              },
            },
          ],
        },
      ],
    };

    const collapsed = render(<Transcript view={view} workspaceRoot="D:\\workspace" />);
    await nextFrame();
    expect(collapsed.lastFrame()).toContain('Search(pattern: "needle", path: "src")');
    expect(collapsed.lastFrame()).toContain("Found 1 line");
    expect(collapsed.lastFrame()).toContain("ctrl+o to expand");
    expect(collapsed.lastFrame()).not.toContain("needle found");
    collapsed.unmount();

    const expanded = render(
      <Transcript expandThinking view={view} workspaceRoot="D:\\workspace" />,
    );
    await nextFrame();
    expect(expanded.lastFrame()).toContain("needle found");
    expanded.unmount();
  });

  it("renders Glob as a Search row instead of Glob(Glob) with raw JSON", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Glob",
                  state: "completed",
                  input: { pattern: "**/*.ts", path: "src" },
                  output: {
                    type: "files_with_matches",
                    files: ["src/a.ts", "src/b.ts"],
                    truncated: false,
                  },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain('Search(pattern: "**/*.ts", path: "src")');
    expect(frame).toContain("Found 2 files");
    expect(frame).not.toContain("Glob(Glob)");
    expect(frame).not.toContain('"pattern"');
    instance.unmount();
  });

  it("renders tool failures as an Error line without a failed suffix", async () => {
    const errorText = Array.from(
      { length: 15 },
      (_, index) => `line ${index + 1} of the failure`,
    ).join("\n");
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Glob",
                  state: "failed",
                  input: { pattern: "**/*.ts", path: "missing" },
                  errorText: `工具调用失败（Glob）：${errorText}`,
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain('Search(pattern: "**/*.ts", path: "missing")');
    expect(frame).toContain("Error: line 1 of the failure");
    expect(frame).toContain("line 10 of the failure");
    expect(frame).not.toContain("line 11 of the failure");
    expect(frame).toContain("… +5 lines (ctrl+o to see all)");
    expect(frame).not.toContain("· failed");
    expect(frame).not.toContain("工具调用失败");
    instance.unmount();
  });

  it("keeps the expand hint for a short failure that still has details", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Grep",
                  state: "failed",
                  input: { pattern: "src/**" },
                  errorText: "工具调用失败（handler-failed）：权限不足",
                  output: {
                    type: "files_with_matches",
                    files: ["src/a.ts"],
                    truncated: false,
                  },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Error: 权限不足");
    expect(frame).toContain("ctrl+o to expand");
    expect(frame).not.toContain("src/a.ts");
    instance.unmount();
  });

  it("labels an interrupted tool without turning it into an error", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Read",
                  state: "interrupted",
                  input: { path: "src/a.ts" },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("· interrupted");
    expect(frame).not.toContain("Error:");
    instance.unmount();
  });

  it("keeps unknown tool input and output behind Ctrl+O", async () => {
    const view = {
      lastSeq: 0,
      messages: [
        {
          id: "assistant-1",
          role: "assistant" as const,
          text: "",
          status: "complete" as const,
          images: [],
          parts: [
            {
              id: "tool-1",
              kind: "tool" as const,
              toolCallId: "call-1",
              toolName: "MysteryTool",
              state: "completed" as const,
              input: { secret: "SECRET_INPUT" },
              output: "Mystery output",
            },
          ],
        },
      ],
    };

    const collapsed = render(<Transcript view={view} workspaceRoot="D:\\workspace" />);
    await nextFrame();
    expect(collapsed.lastFrame()).toContain("MysteryTool");
    expect(collapsed.lastFrame()).toContain("ctrl+o to expand");
    expect(collapsed.lastFrame()).not.toContain("SECRET_INPUT");
    expect(collapsed.lastFrame()).not.toContain("Mystery output");
    collapsed.unmount();

    const expanded = render(
      <Transcript expandThinking view={view} workspaceRoot="D:\\workspace" />,
    );
    await nextFrame();
    expect(expanded.lastFrame()).toContain("SECRET_INPUT");
    expect(expanded.lastFrame()).toContain("Mystery output");
    expanded.unmount();
  });

  it("renders Skill as a named load summary and keeps its body collapsed", async () => {
    const output = [
      '<skill_content name="answra-code">',
      "# answra-code",
      "",
      "SKILL_BODY_LINE",
      "",
      "Base directory for this skill: D:/repo/.agents/skills/answra-code",
      "Relative paths in this skill are relative to this base directory.",
      "</skill_content>",
    ].join("\n");
    const view = {
      lastSeq: 0,
      messages: [
        {
          id: "assistant-1",
          role: "assistant" as const,
          text: "",
          status: "complete" as const,
          images: [],
          parts: [
            {
              id: "tool-1",
              kind: "tool" as const,
              toolCallId: "call-1",
              toolName: "Skill",
              state: "completed" as const,
              input: { name: "answra-code" },
              output,
            },
          ],
        },
      ],
    };

    const collapsed = render(<Transcript view={view} workspaceRoot="D:\\workspace" />);
    await nextFrame();
    expect(collapsed.lastFrame()).toContain("Skill(answra-code)");
    expect(collapsed.lastFrame()).toContain("Loaded 1 line");
    expect(collapsed.lastFrame()).toContain("ctrl+o to expand");
    expect(collapsed.lastFrame()).not.toContain("SKILL_BODY_LINE");
    collapsed.unmount();

    const expanded = render(
      <Transcript expandThinking view={view} workspaceRoot="D:\\workspace" />,
    );
    await nextFrame();
    expect(expanded.lastFrame()).toContain("SKILL_BODY_LINE");
    expect(expanded.lastFrame()).not.toContain("<skill_content");
    expanded.unmount();
  });

  it("renders RunCommand output under the result gutter", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "RunCommand",
                  state: "completed",
                  input: { command: "pnpm test" },
                  output: {
                    kind: "result",
                    result: {
                      stdout: "all tests passed",
                      stderr: "",
                      outcome: { type: "exit", exitCode: 0 },
                    },
                  },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Bash(pnpm test)");
    expect(frame).not.toContain("Done");
    expect(frame).toContain("all tests passed");
    instance.unmount();
  });

  it("renders a persisted failed session snapshot as lines instead of one JSON blob", async () => {
    const output = JSON.stringify({
      status: "completed",
      sessionId: "shell-9",
      stdout: "",
      stderr: ["    at first()", "    at second()", "    at third()", "    at fourth()"].join(
        "\r\n",
      ),
      exitCode: 1,
      outputTruncated: false,
    });

    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Bash",
                  state: "failed",
                  input: { command: "pnpm vitest run" },
                  output,
                  errorText: "命令退出码 1",
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Error: 命令退出码 1");
    expect(frame).toContain("session shell-9");
    expect(frame).toContain("at first()");
    expect(frame).not.toContain("at fourth()");
    expect(frame).not.toContain('"sessionId"');
    expect(frame).not.toContain("\\r\\n");
    instance.unmount();
  });

  it("renders Edit as Update with a condensed diff", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Edit",
                  state: "completed",
                  input: { file_path: "src/a.ts", old_string: "old", new_string: "new" },
                  output: {
                    type: "edited",
                    filePath: "src/a.ts",
                    replacements: 1,
                    replaceAll: false,
                    diff: {
                      hunks: [
                        {
                          oldStart: 1,
                          oldLines: 2,
                          newStart: 1,
                          newLines: 2,
                          lines: [
                            { kind: "context", text: "keep" },
                            { kind: "removed", text: "old" },
                            { kind: "added", text: "new" },
                          ],
                        },
                      ],
                      additions: 1,
                      deletions: 1,
                      truncated: false,
                    },
                  },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Update(src/a.ts)");
    expect(frame).toContain("Added 1 line, removed 1 line");
    expect(frame).toContain("+1 -1");
    expect(frame).toContain("-old");
    expect(frame).toContain("+new");
    instance.unmount();
  });

  it("groups consecutive Read and Grep calls into one row until Ctrl+O", async () => {
    const view = {
      lastSeq: 0,
      messages: [
        {
          id: "assistant-1",
          role: "assistant" as const,
          text: "",
          status: "complete" as const,
          images: [],
          parts: [
            {
              id: "tool-1",
              kind: "tool" as const,
              toolCallId: "call-1",
              toolName: "Read",
              state: "completed" as const,
              input: { file_path: "src/a.ts" },
              output: {
                type: "text",
                filePath: "src/a.ts",
                content: "a",
                numLines: 10,
                startLine: 1,
                totalLines: 10,
              },
            },
            {
              id: "tool-2",
              kind: "tool" as const,
              toolCallId: "call-2",
              toolName: "Read",
              state: "completed" as const,
              input: { file_path: "src/b.ts" },
              output: {
                type: "text",
                filePath: "src/b.ts",
                content: "b",
                numLines: 20,
                startLine: 1,
                totalLines: 20,
              },
            },
            {
              id: "tool-3",
              kind: "tool" as const,
              toolCallId: "call-3",
              toolName: "Grep",
              state: "completed" as const,
              input: { pattern: "needle", path: "src" },
              output: {
                type: "content",
                files: [
                  {
                    path: "src/a.ts",
                    lines: [{ lineNumber: 3, text: "needle found", kind: "match" }],
                  },
                ],
                totalMatches: 1,
                shownMatches: 1,
                truncated: false,
                lineNumbers: true,
              },
            },
          ],
        },
      ],
    };

    const collapsed = render(<Transcript view={view} workspaceRoot="D:\\workspace" />);
    await nextFrame();
    expect(collapsed.lastFrame()).toContain("Searched 1 pattern, read 2 files");
    expect(collapsed.lastFrame()).not.toContain("Read(src/a.ts)");
    collapsed.unmount();

    const expanded = render(
      <Transcript expandThinking view={view} workspaceRoot="D:\\workspace" />,
    );
    await nextFrame();
    expect(expanded.lastFrame()).toContain("Read(src/a.ts)");
    expect(expanded.lastFrame()).toContain('Search(pattern: "needle", path: "src")');
    expanded.unmount();
  });

  it("shows a hidden line count for long tool output", async () => {
    const output = ["line 1", "line 2", "line 3", "line 4", "line 5", "line 6"].join("\n");
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "RunCommand",
                  state: "completed",
                  input: { command: "printf lines" },
                  output: {
                    kind: "result",
                    result: {
                      stdout: output,
                      stderr: "",
                      outcome: { type: "exit", exitCode: 0 },
                    },
                  },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("line 1");
    expect(frame).toContain("line 3");
    expect(frame).not.toContain("line 4");
    expect(frame).toContain("… +3 lines");
    instance.unmount();
  });

  it("renders a running group in present tense with the current target", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "streaming",
              images: [],
              parts: [
                {
                  id: "tool-1",
                  kind: "tool",
                  toolCallId: "call-1",
                  toolName: "Read",
                  state: "running",
                  input: { file_path: "src/a.ts" },
                },
                {
                  id: "tool-2",
                  kind: "tool",
                  toolCallId: "call-2",
                  toolName: "Grep",
                  state: "running",
                  input: { pattern: "needle", path: "src" },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    expect(instance.lastFrame()).toContain("Searching 1 pattern, reading 1 file · needle");
    instance.unmount();
  });

  it("expands one tool by id without expanding the whole transcript", async () => {
    const view = {
      lastSeq: 0,
      messages: [
        {
          id: "assistant-1",
          role: "assistant" as const,
          text: "",
          status: "complete" as const,
          images: [],
          parts: [
            {
              id: "tool-1",
              kind: "tool" as const,
              toolCallId: "call-1",
              toolName: "Grep",
              state: "completed" as const,
              input: { pattern: "needle", path: "src" },
              output: {
                type: "content",
                files: [
                  {
                    path: "src/a.ts",
                    lines: [{ lineNumber: 3, text: "needle found", kind: "match" }],
                  },
                ],
                totalMatches: 1,
                shownMatches: 1,
                truncated: false,
                lineNumbers: true,
              },
            },
          ],
        },
      ],
    };

    const expanded = render(
      <Transcript
        expandedToolIds={new Set(["tool-1"])}
        view={view}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();
    expect(expanded.lastFrame()).toContain("needle found");
    expanded.unmount();
  });

  it("renders web tools with Claude Code style rows and compact result lines", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                {
                  id: "tool-fetch",
                  kind: "tool",
                  toolCallId: "fetch-1",
                  toolName: "WebFetch",
                  state: "completed",
                  input: { url: "https://example.com/docs" },
                  output: {
                    url: "https://example.com/docs",
                    text: "hello from page",
                    bytes: 12_600,
                    status: 200,
                    statusText: "OK",
                    responseTruncated: false,
                    textTruncated: false,
                    empty: false,
                  },
                },
                {
                  id: "tool-search",
                  kind: "tool",
                  toolCallId: "search-1",
                  toolName: "WebSearch",
                  state: "completed",
                  input: { query: "node.js" },
                  output: "搜索「node.js」（2 条）：\n1. [Node](https://nodejs.org/)",
                  durationMs: 842,
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Fetch(https://example.com/docs)");
    expect(frame).toContain("Received 12.3KB (200 OK) (ctrl+o to expand)");
    expect(frame).not.toContain("hello from page");
    expect(frame).toContain('Web Search("node.js")');
    expect(frame).toContain("Did 1 search in 842ms");
    instance.unmount();
  });

  it("keeps consecutive web tool calls as separate rows instead of a searched-patterns group", async () => {
    const webPart = (
      id: string,
      toolName: string,
      input: unknown,
      output: unknown,
    ): ConversationMessagePart => ({
      id,
      kind: "tool",
      toolCallId: id,
      toolName,
      state: "completed",
      input,
      output,
    });
    const fetchOutput = (url: string) => ({
      url,
      text: "hello",
      bytes: 100,
      status: 200,
      statusText: "OK",
    });

    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "complete",
              images: [],
              parts: [
                webPart("s1", "WebSearch", { query: "node.js" }, "搜索「node.js」（1 条）"),
                webPart("s2", "WebSearch", { query: "langgraph" }, "搜索「langgraph」（1 条）"),
                webPart(
                  "f1",
                  "WebFetch",
                  { url: "https://example.com/a" },
                  fetchOutput("https://example.com/a"),
                ),
                webPart(
                  "f2",
                  "WebFetch",
                  { url: "https://example.com/b" },
                  fetchOutput("https://example.com/b"),
                ),
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain('Web Search("node.js")');
    expect(frame).toContain('Web Search("langgraph")');
    expect(frame).toContain("Fetch(https://example.com/a)");
    expect(frame).toContain("Fetch(https://example.com/b)");
    expect(frame).not.toContain("Searched");
    expect(frame).not.toContain("tool calls");
    instance.unmount();
  });

  it("shows progress lines while web tools are running", async () => {
    const instance = render(
      <Transcript
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              text: "",
              status: "streaming",
              images: [],
              parts: [
                {
                  id: "tool-fetch",
                  kind: "tool",
                  toolCallId: "fetch-1",
                  toolName: "WebFetch",
                  state: "running",
                  input: { url: "https://example.com/docs" },
                },
                {
                  id: "tool-search",
                  kind: "tool",
                  toolCallId: "search-1",
                  toolName: "WebSearch",
                  state: "running",
                  input: { query: "node.js" },
                },
              ],
            },
          ],
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    const frame = instance.lastFrame();
    expect(frame).toContain("Fetching…");
    expect(frame).toContain("Searching: node.js");
    instance.unmount();
  });

  it("renders the welcome state and transcript errors", async () => {
    const instance = render(
      <Transcript
        localError="send failed"
        view={{
          lastSeq: 0,
          messages: [
            {
              id: "user-1",
              role: "user",
              text: "find the bug",
              status: "complete",
            },
          ],
          error: "model failed",
        }}
        workspaceRoot="D:\\workspace"
      />,
    );
    await nextFrame();

    expect(instance.lastFrame()).toContain("find the bug");
    expect(instance.lastFrame()).toContain("model failed");
    expect(instance.lastFrame()).toContain("send failed");
    instance.unmount();
  });
});
