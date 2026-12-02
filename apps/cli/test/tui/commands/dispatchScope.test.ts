import { REMOTE_CAPABILITIES, type RemoteCapability } from "@answra/shared/schema";
import { describe, expect, it, vi } from "vitest";
import type { CodingSession } from "../../../src/session/codingSession";
import { TuiViewStore } from "../../../src/tui/app/viewStore";
import { dispatchTuiCommand } from "../../../src/tui/commands/dispatch";
import { parseTuiCommand } from "../../../src/tui/commands/parse";
import type { TuiCommandDeps } from "../../../src/tui/commands/ports";
import type { TuiTargetKind } from "../../../src/tui/targets/target";

interface Fixture {
  targetKind: TuiTargetKind;
  capabilities?: readonly RemoteCapability[];
}

function createDeps({ targetKind, capabilities = REMOTE_CAPABILITIES }: Fixture) {
  const store = new TuiViewStore();
  const connectRemote = vi.fn();
  const disconnectRemote = vi.fn(async () => {});
  const openPanel = vi.fn();
  const deps: TuiCommandDeps = {
    store,
    modelSettings: {} as TuiCommandDeps["modelSettings"],
    runtime: () => ({ runActive: false, activeRunActive: false, compactionActive: false }),
    targetKind: () => targetKind,
    capabilities: () => new Set(capabilities),
    getSession: () => ({}) as CodingSession,
    activateSession: async () => {},
    createNewSession: async () => {},
    deleteSession: async () => undefined,
    compactConversation: async () => ({ status: "compacted" }),
    configureSession: async () => {},
    requestExit: () => {},
    openPanel,
    login: async () => {},
    connectRemote,
    disconnectRemote,
  };
  return { store, deps, connectRemote, disconnectRemote, openPanel };
}

async function run(deps: TuiCommandDeps, text: string): Promise<void> {
  const invocation = parseTuiCommand(text);
  if (invocation === undefined) throw new Error(`expected invocation: ${text}`);
  await dispatchTuiCommand(invocation, deps);
}

describe("dispatch command scope", () => {
  it("rejects /connect on a remote target without calling the connector", async () => {
    const { store, deps, connectRemote } = createDeps({ targetKind: "remote" });

    await run(deps, "/connect");

    expect(connectRemote).not.toHaveBeenCalled();
    expect(store.getSnapshot().notifications.current?.text).toBe(
      "该命令只作用于本机；请先运行 /disconnect 回到本机。",
    );
  });

  it("rejects /disconnect on a local target without calling the connector", async () => {
    const { store, deps, disconnectRemote } = createDeps({ targetKind: "local" });

    await run(deps, "/disconnect");

    expect(disconnectRemote).not.toHaveBeenCalled();
    expect(store.getSnapshot().notifications.current?.text).toBe("当前没有连接远程 host。");
  });

  it("rejects a command whose capability the target does not declare", async () => {
    const { store, deps, openPanel } = createDeps({
      targetKind: "remote",
      capabilities: ["coding", "conversation"],
    });

    await run(deps, "/skills");

    expect(openPanel).not.toHaveBeenCalled();
    expect(store.getSnapshot().notifications.current?.text).toBe(
      "当前目标不支持该命令（缺少 skills 能力）。",
    );
  });

  it("runs a command once the target declares its capability", async () => {
    const { deps, openPanel } = createDeps({ targetKind: "remote" });

    await run(deps, "/skills");

    expect(openPanel).toHaveBeenCalledWith("skills");
  });
});
