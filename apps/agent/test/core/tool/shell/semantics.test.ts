import { describe, expect, it } from "vitest";
import {
  acceptsExitCodeOne,
  shellResultFailure,
  shellSessionFailure,
} from "../../../../src/core/tool/builtin/runCommand/semantics";

function result(exitCode: number | null) {
  return { stdout: "", stderr: "", outcome: { type: "exit" as const, exitCode } };
}

function session(
  status: "running" | "completed" | "timed_out" | "killed",
  exitCode?: number | null,
) {
  return {
    status,
    stdout: "",
    stderr: "",
    ...(exitCode === undefined ? {} : { exitCode }),
  };
}

describe("RunCommand exit semantics", () => {
  it("treats exit code 0 as success and any other code as failure", () => {
    expect(shellResultFailure(result(0), "npm test")).toBeUndefined();
    expect(shellResultFailure(result(7), "npm test")).toEqual({
      code: "operation-failed",
      message: "命令退出码 7",
    });
  });

  it("treats timeout as failure without inventing an exit code", () => {
    expect(
      shellResultFailure({ stdout: "", stderr: "", outcome: { type: "timeout" } }, "sleep 5"),
    ).toEqual({ code: "operation-failed", message: "命令超时，没有正常退出码" });
  });

  it("treats exit code 1 as no result for search and diff commands", () => {
    for (const command of [
      "rg needle .",
      "grep needle file.txt",
      "find . -name x",
      "findstr needle file.txt",
      "diff a.txt b.txt",
      "rg.exe needle .",
      "'C:\\tools\\rg.exe' needle .",
    ]) {
      expect(shellResultFailure(result(1), command), command).toBeUndefined();
    }
  });

  it("keeps exit codes above 1 as failures even for exempt commands", () => {
    expect(shellResultFailure(result(2), "rg needle .")).toEqual({
      code: "operation-failed",
      message: "命令退出码 2",
    });
  });

  it("falls back to default semantics for compound command lines", () => {
    for (const command of [
      "rg needle . | head",
      "cd missing && rg needle .",
      "rg needle .; echo done",
      "rg needle . > out.txt",
      "rg needle .\necho done",
    ]) {
      expect(acceptsExitCodeOne(command), command).toBe(false);
      expect(shellResultFailure(result(1), command), command).toEqual({
        code: "operation-failed",
        message: "命令退出码 1",
      });
    }
  });

  it("does not read the exit status of a continuation as a search result", () => {
    expect(shellResultFailure(result(1), undefined)).toEqual({
      code: "operation-failed",
      message: "命令退出码 1",
    });
  });

  it("maps session snapshots by status", () => {
    expect(shellSessionFailure(session("running"), "rg needle .")).toBeUndefined();
    expect(shellSessionFailure(session("completed", 0), "rg needle .")).toBeUndefined();
    expect(shellSessionFailure(session("completed", 1), "rg needle .")).toBeUndefined();
    expect(shellSessionFailure(session("completed", 1), undefined)).toEqual({
      code: "operation-failed",
      message: "命令退出码 1",
    });
    expect(shellSessionFailure(session("timed_out"), "sleep 5")).toEqual({
      code: "operation-failed",
      message: "命令超时，没有正常退出码",
    });
    expect(shellSessionFailure(session("killed"), "sleep 5")).toEqual({
      code: "operation-failed",
      message: "命令已终止，没有正常退出码",
    });
  });

  it("explains a null exit code caused by a signal", () => {
    expect(
      shellSessionFailure(
        { status: "completed", stdout: "", stderr: "", exitCode: null, signal: "SIGKILL" },
        "node x",
      ),
    ).toEqual({ code: "operation-failed", message: "命令被信号 SIGKILL 终止" });
  });
});
