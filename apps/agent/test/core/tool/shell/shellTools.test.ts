import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  executeToolCall,
  isToolHandlerFailure,
  type ToolContext,
  type ToolResult,
} from "../../../../src/core/tool";
import type {
  ShellSessionSnapshot,
  ShellYieldTimePolicy,
} from "../../../../src/core/tool/builtin/runCommand/process/sessions";
import {
  createShellTools,
  type ShellTools,
} from "../../../../src/core/tool/builtin/runCommand/tool";

const roots: string[] = [];
const toolSets: ShellTools[] = [];

function bypassYieldTimePolicy(options: Parameters<ShellYieldTimePolicy>[0]): number {
  return options.requestedMs ?? 10_000;
}

function createTools(): ShellTools {
  const tools = createShellTools({ yieldTimePolicy: bypassYieldTimePolicy });
  toolSets.push(tools);
  return tools;
}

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

afterEach(async () => {
  await Promise.all(toolSets.splice(0).map((tools) => tools.runCommand.dispose?.()));
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function createRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "answra-agent-shell-"));
  roots.push(root);
  return root;
}

async function execute(
  tools: ShellTools,
  input: Parameters<ShellTools["runCommand"]["handler"]>[0],
  root: string | null,
  signal?: AbortSignal,
): Promise<ToolResult> {
  return executeToolCall(tools.runCommand, input, context(root, signal));
}

function modelText(result: ToolResult): string {
  if (!result.success) throw new Error(result.error.message);
  return result.modelContent;
}

function nodeCommand(scriptPath: string): string {
  if (process.platform === "win32")
    return `& ${quotePowerShell(process.execPath)} ${quotePowerShell(scriptPath)}`;
  return `${quotePosix(process.execPath)} ${quotePosix(scriptPath)}`;
}

function quotePowerShell(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function quotePosix(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.readFile(filePath);
    return true;
  } catch {
    return false;
  }
}

async function waitForPath(filePath: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await pathExists(filePath))) {
    if (Date.now() >= deadline) throw new Error(`等待文件超时: ${filePath}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const PROCESS_TREE_TIMEOUT_MIN_MS = 2_000;
const PROCESS_TREE_START_MARGIN_MS = 2_000;
const PROCESS_TREE_START_WAIT_MS = 15_000;
const PROCESS_TREE_EXIT_WAIT_MS = 5_000;
const PROCESS_TREE_RELEASE_OBSERVE_MS = 1_000;

/**
 * 父进程启动一个孙进程；孙进程写 started 后等待 release，收到 release 再写 marker。
 * 超时/取消后先等孙进程退出，再写 release；如果 marker 仍出现，说明进程树没有收割完。
 */
async function writeProcessTree(workspace: string): Promise<{
  command: string;
  started: string;
  childPid: string;
  release: string;
  marker: string;
}> {
  const started = path.join(workspace, "started.txt");
  const childPid = path.join(workspace, "child.pid");
  const release = path.join(workspace, "release.txt");
  const marker = path.join(workspace, "leaked.txt");
  const child = path.join(workspace, "child.cjs");
  const parent = path.join(workspace, "parent.cjs");
  await fs.writeFile(
    child,
    [
      "const { existsSync, writeFileSync } = require('node:fs')",
      `writeFileSync(${JSON.stringify(started)}, 'started')`,
      "const timer = setInterval(() => {",
      `  if (!existsSync(${JSON.stringify(release)})) return`,
      "  clearInterval(timer)",
      `  writeFileSync(${JSON.stringify(marker)}, 'leaked')`,
      "}, 25)",
    ].join("\n"),
  );
  await fs.writeFile(
    parent,
    [
      "const { spawn } = require('node:child_process')",
      "const { writeFileSync } = require('node:fs')",
      `const child = spawn(process.execPath, [${JSON.stringify(child)}], { stdio: 'ignore' })`,
      `writeFileSync(${JSON.stringify(childPid)}, String(child.pid))`,
      "setTimeout(() => {}, 30_000)",
    ].join("\n"),
  );
  return { command: nodeCommand(parent), started, childPid, release, marker };
}

async function releaseProcessTree(childPidPath: string, release: string): Promise<boolean> {
  const pid = Number.parseInt(await fs.readFile(childPidPath, "utf8"), 10);
  const exited = await waitForProcessExit(pid, PROCESS_TREE_EXIT_WAIT_MS);
  await fs.writeFile(release, "release", "utf8");
  await new Promise((resolve) => setTimeout(resolve, PROCESS_TREE_RELEASE_OBSERVE_MS));
  return exited;
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processExists(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !processExists(pid);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    }
    throw error;
  }
}

describe("RunCommand", { timeout: 30_000 }, () => {
  it("reports a successful empty output with exit code 0", async () => {
    const root = await createRoot();
    const tools = createTools();
    const command = process.platform === "win32" ? "Get-ChildItem -Path . -Force" : "true";
    const result = await execute(tools, { command }, root);

    expect(modelText(result)).toContain("Command completed successfully with no output.");
    expect(modelText(result)).toContain("Exit code: 0");
  });

  it("keeps variables across statements in the same shell process", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "state.txt"), "0123456789", "utf8");
    const tools = createTools();
    const command =
      process.platform === "win32"
        ? "$fi = Get-Item 'state.txt'\nWrite-Host ('Length: ' + $fi.Length)"
        : "value=$(wc -c < state.txt)\nprintf 'Length: %d' \"$value\"";
    const result = await execute(tools, { command }, root);

    expect(modelText(result)).toContain("Length: 10");
  });

  it("reports a non-zero exit code as a failed tool result", async () => {
    const root = await createRoot();
    const tools = createTools();
    const command = process.platform === "win32" ? "cmd /c exit 7" : "sh -c 'exit 7'";
    const result = await execute(tools, { command }, root);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected a failed tool result");
    expect(result.error).toEqual({ code: "operation-failed", message: "命令退出码 7" });
    expect(result.modelContent).toContain("Exit code: 7");
    expect(result.output).toMatchObject({ kind: "result", result: { outcome: { exitCode: 7 } } });
  });

  it("returns UTF-8 output", async () => {
    const root = await createRoot();
    const tools = createTools();
    const command = process.platform === "win32" ? 'Write-Output "中文输出"' : "printf '中文输出'";
    const result = await execute(tools, { command }, root);

    expect(modelText(result)).toContain("中文输出");
  });

  it("runs in a workspace-relative or absolute workdir", async () => {
    const root = await createRoot();
    const nested = path.join(root, "nested");
    await fs.mkdir(nested);
    await fs.writeFile(path.join(nested, "marker.txt"), "nested-marker", "utf8");
    const tools = createTools();
    const command = process.platform === "win32" ? "Get-Content marker.txt" : "cat marker.txt";

    expect(modelText(await execute(tools, { command, workdir: "nested" }, root))).toContain(
      "nested-marker",
    );
    expect(modelText(await execute(tools, { command, workdir: nested }, root))).toContain(
      "nested-marker",
    );
  });

  it("rejects a missing workdir and a workdir that is not a directory", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "file.txt"), "file", "utf8");
    const tools = createTools();

    const missing = await execute(tools, { command: "echo no", workdir: "missing" }, root);
    expect(missing).toMatchObject({
      success: false,
      error: { code: "invalid-input" },
    });
    const notDirectory = await execute(tools, { command: "echo no", workdir: "file.txt" }, root);
    expect(notDirectory).toMatchObject({
      success: false,
      error: { code: "invalid-input" },
    });
  });

  it("falls back to the user's home directory when no workspace is selected", async () => {
    const tools = createTools();
    const command = process.platform === "win32" ? "(Get-Location).Path" : "pwd";
    const home = await fs.realpath(os.homedir());

    const result = await execute(tools, { command }, null);
    expect(result.success).toBe(true);
    expect(modelText(result)).toContain(home);
  });

  it("starts a session and continues it through RunCommand", async () => {
    const root = await createRoot();
    const script = path.join(root, "session.mjs");
    await fs.writeFile(
      script,
      [
        "process.stdout.write('first\\n')",
        "setTimeout(() => process.stdout.write('second\\n'), 250)",
        "setTimeout(() => process.exit(0), 500)",
      ].join("\n"),
    );
    const tools = createTools();
    const started = await execute(tools, { command: nodeCommand(script), yieldTimeMs: 50 }, root);
    let snapshot = JSON.parse(modelText(started)) as ShellSessionSnapshot;
    expect(snapshot.status).toBe("running");
    const sessionId = snapshot.sessionId;
    if (!sessionId) throw new Error("运行中的会话缺少 sessionId。");

    const stdout = [snapshot.stdout];
    const deadline = Date.now() + 15_000;
    while (snapshot.status === "running") {
      if (Date.now() >= deadline) throw new Error("会话未在测试期限内完成。");
      const next = await tools.runCommand.handler({ sessionId, yieldTimeMs: 1_000 }, context(root));
      if (isToolHandlerFailure(next)) throw new Error(next.message);
      if (next.kind !== "session") throw new Error("续接会话应返回 session 快照。");
      snapshot = next.snapshot;
      stdout.push(snapshot.stdout);
    }
    expect(snapshot).toMatchObject({ status: "completed", exitCode: 0 });
    const output = stdout.join("");
    expect(output.match(/first/g)).toHaveLength(1);
    expect(output.match(/second/g)).toHaveLength(1);
  });

  it("writes chars to a running session", async () => {
    const root = await createRoot();
    const script = path.join(root, "stdin.mjs");
    await fs.writeFile(
      script,
      [
        "process.stdin.setEncoding('utf8')",
        "process.stdin.once('data', (data) => {",
        "  process.stdout.write('got:' + data.trim())",
        "  process.exit(0)",
        "})",
      ].join("\n"),
    );
    const tools = createTools();
    const started = await execute(tools, { command: nodeCommand(script), yieldTimeMs: 50 }, root);
    const startedSnapshot = JSON.parse(modelText(started)) as ShellSessionSnapshot;
    const sessionId = startedSnapshot.sessionId;
    if (!sessionId) throw new Error("运行中的会话缺少 sessionId。");

    let snapshot = startedSnapshot;
    const stdout = [startedSnapshot.stdout];
    let next = await execute(tools, { sessionId, chars: "hello\n", yieldTimeMs: 2_000 }, root);
    if (isToolHandlerFailure(next)) throw new Error(next.message);
    snapshot = JSON.parse(modelText(next)) as ShellSessionSnapshot;
    stdout.push(snapshot.stdout);

    const deadline = Date.now() + 15_000;
    while (!stdout.join("").includes("got:hello") && snapshot.status === "running") {
      if (Date.now() >= deadline) throw new Error("会话未在测试期限内输出 stdin 结果。");
      next = await execute(tools, { sessionId, yieldTimeMs: 1_000 }, root);
      if (isToolHandlerFailure(next)) throw new Error(next.message);
      snapshot = JSON.parse(modelText(next)) as ShellSessionSnapshot;
      stdout.push(snapshot.stdout);
    }
    expect(stdout.join("")).toContain("got:hello");
  });

  it("turns an unknown sessionId into an invalid-input failure", async () => {
    const tools = createTools();
    const result = await execute(tools, { sessionId: "unknown-session", yieldTimeMs: 1 }, null);

    expect(result).toMatchObject({
      success: false,
      error: { code: "invalid-input" },
    });
  });

  it("rejects an empty or non-string command before execution", async () => {
    const tools = createTools();

    const blank = await execute(tools, { command: "   " }, null);
    const nonString = await execute(tools, { command: 42 as unknown as string }, null);

    expect(blank).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "RunCommand 的 command 必须是非空字符串" },
    });
    expect(nonString).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "RunCommand 的 command 必须是非空字符串" },
    });
  });

  it("rejects a non-string workdir before execution", async () => {
    const tools = createTools();

    const result = await execute(
      tools,
      { command: "echo hi", workdir: 42 as unknown as string },
      null,
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "RunCommand 的 workdir 必须是字符串" },
    });
  });

  it("rejects an empty or non-string sessionId before execution", async () => {
    const tools = createTools();

    const blank = await execute(tools, { sessionId: "   " }, null);
    const nonString = await execute(tools, { sessionId: 42 as unknown as string }, null);

    expect(blank).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "RunCommand 的 sessionId 必须是非空字符串" },
    });
    expect(nonString).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "RunCommand 的 sessionId 必须是非空字符串" },
    });
  });

  it("rejects a non-empty command or chars that conflicts with the chosen mode", async () => {
    const tools = createTools();

    expect(await execute(tools, { command: "echo hi", sessionId: "s-1" }, null)).toMatchObject({
      success: false,
      error: { code: "invalid-input" },
    });
    expect(await execute(tools, { command: "echo hi", chars: "y\n" }, null)).toMatchObject({
      success: false,
      error: { code: "invalid-input" },
    });
  });

  it("ignores blank command/chars and start-only options when continuing a session", async () => {
    const root = await createRoot();
    const script = path.join(root, "continue.mjs");
    await fs.writeFile(script, "setTimeout(() => process.exit(0), 300)");
    const tools = createTools();
    const started = await execute(tools, { command: nodeCommand(script), yieldTimeMs: 50 }, root);
    const startedSnapshot = JSON.parse(modelText(started)) as ShellSessionSnapshot;
    const sessionId = startedSnapshot.sessionId;
    if (!sessionId) throw new Error("运行中的会话缺少 sessionId。");

    const continued = await execute(
      tools,
      {
        sessionId,
        command: "",
        chars: "",
        workdir: ".",
        timeoutMs: 1_000,
        yieldTimeMs: 2_000,
      },
      root,
    );

    expect(continued.success).toBe(true);
    expect((JSON.parse(modelText(continued)) as ShellSessionSnapshot).sessionId).toBe(sessionId);
  });

  it("treats an empty chars field as absent when starting a command", async () => {
    const root = await createRoot();
    const tools = createTools();

    const result = await execute(tools, { command: "echo hi", chars: "" }, root);

    expect(result.success).toBe(true);
    expect(modelText(result)).toContain("hi");
  });

  it("truncates long output and keeps both ends", async () => {
    const root = await createRoot();
    const script = path.join(root, "long.mjs");
    await fs.writeFile(script, "process.stdout.write('start-' + 'x'.repeat(5000) + '-end')");
    const tools = createTools();
    const result = await execute(
      tools,
      { command: nodeCommand(script), maxOutputLength: 120 },
      root,
    );

    expect(modelText(result)).toContain("start-");
    expect(modelText(result)).toContain("-end");
    expect(modelText(result)).toContain("output truncated");
  });

  it("terminates the whole process tree on timeout", async () => {
    const root = await createRoot();
    const { command, started, childPid, release, marker } = await writeProcessTree(root);
    const tools = createTools();
    const warmupStartedAt = Date.now();
    await execute(tools, { command: "echo ready" }, root);
    const startupMs = Date.now() - warmupStartedAt;
    const timeoutMs = Math.max(
      PROCESS_TREE_TIMEOUT_MIN_MS,
      startupMs + PROCESS_TREE_START_MARGIN_MS,
    );

    const pending = execute(tools, { command, timeoutMs }, root);
    await waitForPath(started, timeoutMs);
    const result = await pending;

    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected a failed tool result");
    expect(result.error).toEqual({ code: "operation-failed", message: "命令超时，没有正常退出码" });
    expect(result.modelContent).toContain("Command timed out");
    expect(result.output).toMatchObject({
      kind: "result",
      result: { outcome: { type: "timeout" } },
    });
    expect(await releaseProcessTree(childPid, release)).toBe(true);
    expect(await pathExists(marker)).toBe(false);
  }, 30_000);

  it("terminates the whole process tree when the run is cancelled", async () => {
    const root = await createRoot();
    const { command, started, childPid, release, marker } = await writeProcessTree(root);
    const tools = createTools();
    const controller = new AbortController();
    const pending = execute(tools, { command }, root, controller.signal);
    await waitForPath(started, PROCESS_TREE_START_WAIT_MS);
    controller.abort();
    const result = await pending;

    expect(result).toMatchObject({ success: false, error: { code: "aborted" } });
    expect(await releaseProcessTree(childPid, release)).toBe(true);
    expect(await pathExists(marker)).toBe(false);
  }, 30_000);

  it("cleans the PowerShell error wrapper without losing the message", async () => {
    if (process.platform !== "win32") return;
    const root = await createRoot();
    const tools = createTools();
    const result = await execute(tools, { command: 'Write-Error "中文错误"' }, root);
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected a failed tool result");
    const text = result.modelContent;

    expect(text).toContain("中文错误");
    expect(text).not.toContain("\uFFFD");
    expect(text).not.toMatch(/CategoryInfo|FullyQualifiedErrorId|\[Console\]::|所在位置|At line:/);
  });
});
