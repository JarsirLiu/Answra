import { describe, expect, it, vi } from "vitest";
import { TuiViewStore } from "../../../src/tui/app/viewStore";
import { dispatchTuiCommand } from "../../../src/tui/commands/dispatch";
import { parseTuiCommand } from "../../../src/tui/commands/parse";
import type { TuiCommandDeps } from "../../../src/tui/commands/ports";
import type { TuiTargetKind } from "../../../src/tui/targets/target";

function createDeps(targetKind: TuiTargetKind = "local") {
  const store = new TuiViewStore();
  const openPanel = vi.fn();
  const reconnect = vi.fn(async () => ({ servers: [], diagnostics: [] }));
  const setEnabled = vi.fn(async () => ({ servers: [], diagnostics: [] }));
  const deps: TuiCommandDeps = {
    store,
    modelSettings: {} as TuiCommandDeps["modelSettings"],
    runtime: () => ({ runActive: false, activeRunActive: false, compactionActive: false }),
    targetKind: () => targetKind,
    capabilities: () => new Set(),
    getSession: () => undefined,
    activateSession: async () => {},
    createNewSession: async () => {},
    deleteSession: async () => undefined,
    compactConversation: async () => ({ status: "compacted" }),
    configureSession: async () => {},
    requestExit: () => {},
    openPanel,
    login: async () => {},
    connectRemote: async () => ({ label: "remote", workspaceRoot: "/remote" }),
    disconnectRemote: async () => {},
    mcp: {
      snapshot: async () => ({ servers: [], diagnostics: [] }),
      reconnect,
      setEnabled,
    },
  };
  return { store, deps, openPanel, reconnect, setEnabled };
}

async function run(deps: TuiCommandDeps, text: string): Promise<void> {
  const invocation = parseTuiCommand(text);
  if (invocation === undefined) throw new Error(`expected invocation: ${text}`);
  await dispatchTuiCommand(invocation, deps);
}

describe("handleMcp", () => {
  it("opens the panel without arguments", async () => {
    const { deps, openPanel } = createDeps();
    await run(deps, "/mcp");
    expect(openPanel).toHaveBeenCalledWith("mcp");
  });

  it("reconnects one server or every failed server", async () => {
    const { deps, reconnect, store } = createDeps();
    await run(deps, "/mcp reconnect files");
    expect(reconnect).toHaveBeenCalledWith("files");
    await run(deps, "/mcp reconnect all");
    expect(reconnect).toHaveBeenCalledWith("all");
    expect(store.getSnapshot().notifications.current?.tone).toBe("success");
  });

  it("enables and disables a server in the current project", async () => {
    const { deps, setEnabled } = createDeps();
    await run(deps, "/mcp enable files");
    expect(setEnabled).toHaveBeenCalledWith("files", true);
    await run(deps, "/mcp disable files");
    expect(setEnabled).toHaveBeenCalledWith("files", false);
  });

  it("rejects malformed arguments and enable/disable all", async () => {
    const { deps, store, setEnabled } = createDeps();
    await run(deps, "/mcp enable all");
    expect(setEnabled).not.toHaveBeenCalled();
    expect(store.getSnapshot().notifications.current?.text).toContain("只接受单个 server 名");

    await run(deps, "/mcp reconnect");
    expect(store.getSnapshot().notifications.current?.text).toContain("/mcp");

    await run(deps, "/mcp unknown");
    expect(store.getSnapshot().notifications.current?.text).toContain("/mcp");
  });

  it("is local-only", async () => {
    const { deps, openPanel, store } = createDeps("remote");
    await run(deps, "/mcp");
    expect(openPanel).not.toHaveBeenCalled();
    expect(store.getSnapshot().notifications.current?.text).toContain("只作用于本机");
  });
});
