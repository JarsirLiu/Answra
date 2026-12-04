/**
 * RunCommand 退出码语义：把「进程执行完成」与「结果失败」分开。
 *
 * 非零退出码默认是失败。`grep`/`rg`/`find`/`diff`/`findstr` 的退出码 1 表示
 * 「没有匹配 / 部分目录不可读 / 文件有差异」，不是错误；但只有在命令行是单条
 * 简单命令时才成立。含管道、重定向、顺序执行或续行时，聚合退出码不再等于首条
 * 命令的退出码（例如 `cd 缺失目录 && rg x`），此时退回默认语义。
 *
 * 复刻 Claude Code `BashTool/commandSemantics.ts` 的规则，并补 Windows 的 `findstr`。
 */

import type { ToolResultFailure } from "../../contracts";
import type { ShellOutputResult } from "./process/oneShot";
import type { ShellSessionSnapshot } from "./process/sessions";

/** 退出码 1 属于正常结果的可执行文件名。 */
const EXIT_ONE_ACCEPTED: ReadonlySet<string> = new Set(["grep", "rg", "find", "findstr", "diff"]);

/** 出现这些字符时，整条命令行的退出码不等于首条命令的退出码。 */
const COMPOUND_COMMAND_PATTERN = /[|;&<>`\r\n]/;

const EXECUTABLE_EXTENSION_PATTERN = /\.(?:exe|cmd|bat|ps1)$/;

export function shellResultFailure(
  result: ShellOutputResult,
  command: string | undefined,
): ToolResultFailure | undefined {
  if (result.outcome.type === "timeout") return timedOutFailure();
  return exitFailure(result.outcome.exitCode, command, undefined);
}

export function shellSessionFailure(
  snapshot: ShellSessionSnapshot,
  command: string | undefined,
): ToolResultFailure | undefined {
  if (snapshot.status === "running") return undefined;
  if (snapshot.status === "timed_out") return timedOutFailure();
  if (snapshot.status === "killed")
    return { code: "operation-failed", message: "命令已终止，没有正常退出码" };
  return exitFailure(snapshot.exitCode, command, snapshot.signal);
}

/** 判断退出码 1 是否只是「没有匹配/有差异」，从而不算失败。 */
export function acceptsExitCodeOne(command: string | undefined): boolean {
  const base = baseCommand(command);
  return base !== undefined && EXIT_ONE_ACCEPTED.has(base);
}

function exitFailure(
  exitCode: number | null | undefined,
  command: string | undefined,
  signal: string | null | undefined,
): ToolResultFailure | undefined {
  if (exitCode === null || exitCode === undefined) {
    return signal
      ? { code: "operation-failed", message: `命令被信号 ${signal} 终止` }
      : { code: "operation-failed", message: "命令没有可用的退出码" };
  }
  if (exitCode === 0) return undefined;
  if (exitCode === 1 && acceptsExitCodeOne(command)) return undefined;
  return { code: "operation-failed", message: `命令退出码 ${exitCode}` };
}

function timedOutFailure(): ToolResultFailure {
  return { code: "operation-failed", message: "命令超时，没有正常退出码" };
}

/** 只识别单条简单命令的首个可执行文件名；复合命令行返回 undefined。 */
function baseCommand(command: string | undefined): string | undefined {
  if (command === undefined || COMPOUND_COMMAND_PATTERN.test(command)) return undefined;
  const raw = command.trim().split(/\s+/)[0];
  const token = raw?.replace(/^['"]+|['"]+$/g, "");
  if (!token) return undefined;
  const name = token.split(/[\\/]/).pop() ?? token;
  return name.toLowerCase().replace(EXECUTABLE_EXTENSION_PATTERN, "");
}
