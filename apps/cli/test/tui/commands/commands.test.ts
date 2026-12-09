import { describe, expect, it } from "vitest";
import {
  completeTuiCommand,
  findTuiCommand,
  suggestTuiCommands,
  TUI_COMMANDS,
  tuiCommandArgumentHint,
  tuiCommandHelpUsage,
  tuiCommandPrefix,
} from "../../../src/tui/commands/catalog";
import { TUI_HELP_LINES } from "../../../src/tui/commands/help";
import { parseTuiCommand } from "../../../src/tui/commands/parse";

function requireCommand(name: string) {
  const command = findTuiCommand(name);
  if (command === undefined) throw new Error(`missing command: ${name}`);
  return command;
}

describe("parseTuiCommand", () => {
  it("parses local commands with surrounding whitespace", () => {
    expect(parseTuiCommand("  /help ")).toMatchObject({ command: { kind: "help" }, args: [] });
    expect(parseTuiCommand("/clear")).toMatchObject({ command: { kind: "clear" }, args: [] });
    expect(parseTuiCommand("/new")).toMatchObject({ command: { kind: "new" }, args: [] });
    expect(parseTuiCommand("/sessions")).toMatchObject({ command: { kind: "sessions" }, args: [] });
    expect(parseTuiCommand("/skills")).toMatchObject({ command: { kind: "skills" }, args: [] });
    expect(parseTuiCommand("/resume abc")).toMatchObject({
      command: { kind: "resume" },
      args: ["abc"],
    });
    expect(parseTuiCommand("/delete abc")).toMatchObject({
      command: { kind: "delete" },
      args: ["abc"],
    });
    expect(parseTuiCommand("/compact")).toMatchObject({ command: { kind: "compact" }, args: [] });
    expect(parseTuiCommand("/compact 保留迁移决定")).toMatchObject({
      command: { kind: "compact" },
      args: ["保留迁移决定"],
    });
    expect(parseTuiCommand("/config")).toEqual({ name: "config" });
    expect(parseTuiCommand("/provider")).toMatchObject({
      command: { kind: "provider" },
      args: [],
    });
    expect(parseTuiCommand("/providers")).toMatchObject({
      command: { kind: "provider" },
      args: [],
    });
    expect(parseTuiCommand("/quit")).toMatchObject({ command: { kind: "exit" }, args: [] });
  });

  it("reports unknown slash commands", () => {
    expect(parseTuiCommand("/unknown")).toEqual({ name: "unknown" });
    expect(parseTuiCommand("/")).toEqual({ name: "" });
  });

  it("parses model commands and their arguments", () => {
    expect(parseTuiCommand("/model")).toMatchObject({ command: { kind: "model" }, args: [] });
    expect(parseTuiCommand("/model qwen")).toMatchObject({
      command: { kind: "model" },
      args: ["qwen"],
    });
    expect(parseTuiCommand(" /model add http://127.0.0.1:1234/v1 qwen qwen-vl ")).toMatchObject({
      command: { kind: "model" },
      args: ["add", "http://127.0.0.1:1234/v1", "qwen", "qwen-vl"],
    });
    expect(parseTuiCommand("/effort high")).toMatchObject({
      command: { kind: "effort" },
      args: ["high"],
    });
  });

  it("leaves normal prompts untouched", () => {
    expect(parseTuiCommand("fix the bug")).toBeUndefined();
    expect(parseTuiCommand("/path/to/file")).toEqual({ name: "path/to/file" });
  });

  it("suggests every local command and filters by name or alias", () => {
    expect(suggestTuiCommands("").map((command) => command.name)).toEqual([
      "help",
      "clear",
      "new",
      "sessions",
      "skills",
      "mcp",
      "resume",
      "delete",
      "compact",
      "model",
      "provider",
      "effort",
      "login",
      "logout",
      "status",
      "remote",
      "connect",
      "disconnect",
      "exit",
    ]);
    expect(suggestTuiCommands("co").map((command) => command.name)).toEqual(["compact", "connect"]);
    expect(suggestTuiCommands("mo").map((command) => command.name)).toEqual(["model"]);
    expect(suggestTuiCommands("pro").map((command) => command.name)).toEqual(["provider"]);
    expect(suggestTuiCommands("providers").map((command) => command.name)).toEqual(["provider"]);
    expect(suggestTuiCommands("log").map((command) => command.name)).toEqual(["login", "logout"]);
    expect(suggestTuiCommands("qu").map((command) => command.name)).toEqual(["exit"]);
    expect(suggestTuiCommands("压缩").map((command) => command.name)).toEqual(["compact"]);
    expect(suggestTuiCommands("zzz")).toEqual([]);
  });

  it("keeps exact names and aliases ahead of partial matches", () => {
    expect(suggestTuiCommands("model").map((command) => command.name)).toEqual(["model"]);
    expect(suggestTuiCommands("quit").map((command) => command.name)).toEqual(["exit"]);
  });

  it("puts recently executed commands first for an empty query", () => {
    expect(suggestTuiCommands("", ["model", "help"]).map((command) => command.name)).toEqual([
      "model",
      "help",
      "clear",
      "new",
      "sessions",
      "skills",
      "mcp",
      "resume",
      "delete",
      "compact",
      "provider",
      "effort",
      "login",
      "logout",
      "status",
      "remote",
      "connect",
      "disconnect",
      "exit",
    ]);
  });

  it("shows argument hints only before real arguments are typed", () => {
    expect(tuiCommandArgumentHint("/compact")).toBe("[instructions]");
    expect(tuiCommandArgumentHint("/compact ")).toBe("[instructions]");
    expect(tuiCommandArgumentHint("/resume ")).toBe("<ID|前缀>");
    expect(tuiCommandArgumentHint("/effort")).toBe("[档位|default]");
    expect(tuiCommandArgumentHint("/compact  ")).toBeUndefined();
    expect(tuiCommandArgumentHint("/compact 保留迁移")).toBeUndefined();
    expect(tuiCommandArgumentHint("/help")).toBeUndefined();
    expect(tuiCommandArgumentHint("/unknown")).toBeUndefined();
    expect(tuiCommandArgumentHint("compact")).toBeUndefined();
  });

  it("completes command names and leaves room for arguments", () => {
    expect(completeTuiCommand(requireCommand("help"))).toBe("/help");
    expect(completeTuiCommand(requireCommand("clear"))).toBe("/clear");
    expect(completeTuiCommand(requireCommand("compact"))).toBe("/compact ");
    expect(completeTuiCommand(requireCommand("provider"))).toBe("/provider");
    expect(completeTuiCommand(requireCommand("model"))).toBe("/model ");
    expect(completeTuiCommand(requireCommand("effort"))).toBe("/effort ");
    expect(completeTuiCommand(requireCommand("quit"))).toBe("/exit");
  });

  it("only treats a leading slash without whitespace as a command prefix", () => {
    expect(tuiCommandPrefix("/")).toBe("");
    expect(tuiCommandPrefix("/mo")).toBe("mo");
    expect(tuiCommandPrefix("/model qwen")).toBeUndefined();
    expect(tuiCommandPrefix(" /model")).toBeUndefined();
    expect(tuiCommandPrefix("fix")).toBeUndefined();
  });

  it("derives every help line from the command catalog", () => {
    const helpText = TUI_HELP_LINES.join("\n");
    for (const command of TUI_COMMANDS) {
      expect(helpText).toContain(tuiCommandHelpUsage(command));
      expect(helpText).toContain(command.summary);
      for (const detail of command.helpDetails ?? []) {
        expect(helpText).toContain(detail.usage);
        expect(helpText).toContain(detail.summary);
      }
    }
    expect(helpText).not.toContain("/model add");
  });
});

describe("catalog access", () => {
  it("keeps view-only commands available while a run is active", () => {
    for (const name of [
      "help",
      "status",
      "sessions",
      "skills",
      "resume",
      "new",
      "delete",
      "exit",
    ]) {
      expect(requireCommand(name).access).toEqual({ whileRunning: "allow" });
    }
  });

  it("scopes session mutations to the active run and global mutations to all runs", () => {
    // 删除后台/历史会话不依赖活动会话；当前会话由控制器按目标拒绝。
    expect(requireCommand("clear").access).toMatchObject({
      whileRunning: "deny",
      scope: "active",
    });
    for (const name of ["model", "provider", "effort", "compact"]) {
      expect(requireCommand(name).access).toMatchObject({
        whileRunning: "deny",
        scope: "all",
      });
    }
  });
});

describe("catalog availability", () => {
  it("keeps account, host lifecycle and connection commands local", () => {
    for (const name of ["login", "logout", "status", "remote", "connect"]) {
      expect(requireCommand(name).availability).toBe("local");
    }
  });

  it("only allows /disconnect while connected to a remote target", () => {
    expect(requireCommand("disconnect").availability).toBe("remote");
  });

  it("keeps /effort local because remote hosts do not expose it yet", () => {
    expect(requireCommand("effort").availability).toBe("local");
  });

  it("declares the capability each target-scoped command needs", () => {
    expect(requireCommand("sessions").requires).toBe("sessions");
    expect(requireCommand("resume").requires).toBe("sessions");
    expect(requireCommand("delete").requires).toBe("session-delete");
    expect(requireCommand("compact").requires).toBe("compaction");
    expect(requireCommand("skills").requires).toBe("skills");
    expect(requireCommand("model").requires).toBe("model-settings");
    expect(requireCommand("provider").requires).toBe("model-saved");
    expect(requireCommand("effort").requires).toBe("model-settings");
  });

  it("leaves target-internal commands without a capability requirement", () => {
    for (const name of ["help", "clear", "new", "exit"]) {
      expect(requireCommand(name).requires).toBeUndefined();
    }
  });
});
