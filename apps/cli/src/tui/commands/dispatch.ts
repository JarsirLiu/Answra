/** TUI 本地命令分派：唯一执行边界；固定顺序判 availability、access、capability，再按 kind 调用 handler。 */
import { accessDenial } from "./access";
import { availabilityDenial, capabilityDenial } from "./availability";
import type { TuiCommandKind } from "./catalog";
import { handleLogin, handleLogout, handleStatus } from "./handlers/account";
import { handleMcp } from "./handlers/mcp";
import { handleExit, handleHelp } from "./handlers/meta";
import { handleEffort, handleModel, handleProvider } from "./handlers/model";
import { handleConnect, handleDisconnect, handleRemote } from "./handlers/remote";
import {
  handleClear,
  handleCompact,
  handleDelete,
  handleNew,
  handleResume,
  handleSessions,
} from "./handlers/session";
import { handleSkills } from "./handlers/skill";
import type { TuiCommandInvocation } from "./parse";
import type { TuiCommandDeps } from "./ports";

export async function dispatchTuiCommand(
  invocation: TuiCommandInvocation,
  deps: TuiCommandDeps,
): Promise<void> {
  if (invocation.command === undefined) {
    deps.store.notify({
      key: "command",
      text: `未知命令：/${invocation.name}\n输入 /help 查看可用命令。`,
      tone: "warning",
    });
    return;
  }
  const command = invocation.command;

  const scopeDenial = availabilityDenial(command.availability, deps.targetKind());
  if (scopeDenial !== undefined) {
    deps.store.notify({ key: "target", text: scopeDenial, tone: "warning" });
    return;
  }
  const accessDenialText = accessDenial(command.access, deps.runtime());
  if (accessDenialText !== undefined) {
    deps.store.notify({ key: "access", text: accessDenialText, tone: "warning" });
    return;
  }
  const capabilityDenialText = capabilityDenial(command.requires, deps.capabilities());
  if (capabilityDenialText !== undefined) {
    deps.store.notify({ key: "capability", text: capabilityDenialText, tone: "warning" });
    return;
  }

  try {
    await runHandler(command.kind, invocation.args, deps);
  } catch (error) {
    deps.store.notify({ key: "command-error", text: messageOf(error), tone: "error" });
  }
}

function runHandler(
  kind: TuiCommandKind,
  args: readonly string[],
  deps: TuiCommandDeps,
): void | Promise<void> {
  switch (kind) {
    case "help":
      return handleHelp(args, deps);
    case "clear":
      return handleClear(args, deps);
    case "new":
      return handleNew(args, deps);
    case "sessions":
      return handleSessions(args, deps);
    case "skills":
      return handleSkills(args, deps);
    case "mcp":
      return handleMcp(args, deps);
    case "resume":
      return handleResume(args, deps);
    case "delete":
      return handleDelete(args, deps);
    case "compact":
      return handleCompact(args, deps);
    case "exit":
      return handleExit(args, deps);
    case "model":
      return handleModel(args, deps);
    case "provider":
      return handleProvider(args, deps);
    case "effort":
      return handleEffort(args, deps);
    case "login":
      return handleLogin(args, deps);
    case "logout":
      return handleLogout(args, deps);
    case "status":
      return handleStatus(args, deps);
    case "remote":
      return handleRemote(args, deps);
    case "connect":
      return handleConnect(args, deps);
    case "disconnect":
      return handleDisconnect(args, deps);
    default:
      return assertNever(kind);
  }
}

function assertNever(value: never): never {
  throw new Error(`未处理的命令类型：${String(value)}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
