import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { McpServerView, McpSnapshot } from "../../../src/mcp/contracts";
import { McpPanel } from "../../../src/tui/panels/McpPanel";

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const FILES: McpServerView = {
  id: "files",
  source: "project",
  enabled: true,
  toggleable: true,
  status: "connected",
  toolCount: 1,
  toolNames: ["read.file"],
  endpoint: { kind: "stdio", command: "npx", args: ["-y", "server-files"] },
  configPath: "D:/repo/.answra/mcp.json",
};

const WEB: McpServerView = {
  id: "web",
  source: "global",
  enabled: true,
  toggleable: true,
  status: "disabled",
  reason: "已在本项目禁用（/mcp 可开启）",
  toolCount: 0,
  toolNames: [],
  endpoint: { kind: "http", origin: "https://mcp.example.test" },
  configPath: "C:/config/mcp.json",
};

const SNAPSHOT: McpSnapshot = { servers: [FILES, WEB], diagnostics: [] };

describe("McpPanel", () => {
  it("groups servers by source and shows status, tools and details", async () => {
    const close = vi.fn();
    const instance = render(
      <McpPanel
        close={close}
        load={async () => SNAPSHOT}
        reconnect={async () => SNAPSHOT}
        setEnabled={async () => SNAPSHOT}
      />,
    );

    await vi.waitFor(() => expect(instance.lastFrame()).toContain("files"));
    let frame = instance.lastFrame() ?? "";
    expect(frame).toContain("Project MCPs（1）");
    expect(frame).toContain("User MCPs（1）");
    expect(frame).toContain("connected");
    expect(frame).toContain("1 tools");
    expect(frame).toContain("disabled");

    instance.stdin.write("\r");
    await tick();
    frame = instance.lastFrame() ?? "";
    expect(frame).toContain("npx -y server-files");
    expect(frame).toContain("read.file");
    expect(frame).toContain("D:/repo/.answra/mcp.json");

    instance.stdin.write("\u001b");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("MCP Servers"));
    instance.stdin.write("\u001b");
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
  });

  it("reconnects the focused server and toggles a disabled one", async () => {
    const reconnect = vi.fn(async () => SNAPSHOT);
    const setEnabled = vi.fn(async () => SNAPSHOT);
    const instance = render(
      <McpPanel
        close={() => {}}
        load={async () => SNAPSHOT}
        reconnect={reconnect}
        setEnabled={setEnabled}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("files"));

    instance.stdin.write("r");
    await vi.waitFor(() => expect(reconnect).toHaveBeenCalledWith("files"));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("已重连：files"));

    instance.stdin.write("\u001b[B");
    await tick();
    instance.stdin.write(" ");
    await vi.waitFor(() => expect(setEnabled).toHaveBeenCalledWith("web", true));
  });

  it("keeps a config-disabled server read-only and explains why", async () => {
    const configDisabled: McpServerView = {
      ...WEB,
      status: "disabled",
      toggleable: false,
      reason: "配置中已禁用（enabled=false）",
    };
    const setEnabled = vi.fn(async () => SNAPSHOT);
    const instance = render(
      <McpPanel
        close={() => {}}
        load={async () => ({ servers: [configDisabled], diagnostics: [] })}
        reconnect={async () => SNAPSHOT}
        setEnabled={setEnabled}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("web"));

    instance.stdin.write(" ");
    await vi.waitFor(() =>
      expect(instance.lastFrame()).toContain("在配置中禁用，请编辑 C:/config/mcp.json"),
    );
    expect(setEnabled).not.toHaveBeenCalled();
  });
});
