import { describe, expect, it } from "vitest";
import { availabilityDenial, capabilityDenial } from "../../../src/tui/commands/availability";
import { TUI_COMMANDS, type TuiCommandKind } from "../../../src/tui/commands/catalog";

/** 只在本机目标下允许执行的命令。 */
const LOCAL_ONLY: readonly TuiCommandKind[] = [
  "login",
  "logout",
  "status",
  "remote",
  "connect",
  "mcp",
  "effort",
];
/** 只在远程目标下允许执行的命令。 */
const REMOTE_ONLY: readonly TuiCommandKind[] = ["disconnect"];

describe("command availability truth table", () => {
  for (const command of TUI_COMMANDS) {
    it(`${command.name} follows its declared scope in both targets`, () => {
      expect(availabilityDenial(command.availability, "local") === undefined).toBe(
        !REMOTE_ONLY.includes(command.kind),
      );
      expect(availabilityDenial(command.availability, "remote") === undefined).toBe(
        !LOCAL_ONLY.includes(command.kind),
      );
    });
  }

  it("uses one message per target mismatch", () => {
    expect(availabilityDenial("local", "remote")).toBe(
      "该命令只作用于本机；请先运行 /disconnect 回到本机。",
    );
    expect(availabilityDenial("remote", "local")).toBe("当前没有连接远程 host。");
  });
});

describe("command capability precheck", () => {
  it("allows commands without a capability requirement", () => {
    expect(capabilityDenial(undefined, new Set())).toBeUndefined();
  });

  it("allows a requirement the target declares", () => {
    expect(capabilityDenial("sessions", new Set(["sessions"]))).toBeUndefined();
  });

  it("rejects a requirement the target does not declare", () => {
    expect(capabilityDenial("sessions", new Set())).toBe(
      "当前目标不支持该命令（缺少 sessions 能力）。",
    );
  });
});
