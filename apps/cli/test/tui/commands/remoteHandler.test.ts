import { describe, expect, it, vi } from "vitest";
import {
  handleConnect,
  handleDisconnect,
  handleRemote,
} from "../../../src/tui/commands/handlers/remote";
import type { TuiCommandDeps } from "../../../src/tui/commands/ports";

function createDeps(overrides: Partial<TuiCommandDeps> = {}): {
  deps: TuiCommandDeps;
  notify: ReturnType<typeof vi.fn>;
} {
  const notify = vi.fn();
  const deps = {
    store: { notify },
    ...overrides,
  } as unknown as TuiCommandDeps;
  return { deps, notify };
}

describe("/remote revoke", () => {
  it("revokes the active host and confirms", async () => {
    const revokeRemoteHost = vi.fn(async () => {});
    const { deps, notify } = createDeps({
      revokeRemoteHost,
      activeRemote: () => ({ keyId: "key-1", code: "answra1-code" }),
    });

    await handleRemote(["revoke"], deps);

    expect(revokeRemoteHost).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "已撤销远程连接码并停止 host。", tone: "success" }),
    );
  });

  it("does nothing when no host is running", async () => {
    const revokeRemoteHost = vi.fn(async () => {});
    const { deps, notify } = createDeps({
      revokeRemoteHost,
      activeRemote: () => undefined,
    });

    await handleRemote(["revoke"], deps);

    expect(revokeRemoteHost).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "当前没有开启远程 host。", tone: "info" }),
    );
  });

  it("rejects unknown arguments", async () => {
    const { deps, notify } = createDeps();

    await handleRemote(["status"], deps);

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "用法：/remote 或 /remote revoke。", tone: "warning" }),
    );
  });

  it("warns when the environment cannot revoke", async () => {
    const { deps, notify } = createDeps({
      activeRemote: () => ({ keyId: "key-1" }),
    });

    await handleRemote(["revoke"], deps);

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "当前环境不支持撤销远程连接码。", tone: "warning" }),
    );
  });
});

describe("/connect", () => {
  it("passes a pasted code to the remote factory", async () => {
    const connectRemote = vi.fn(async () => ({
      label: "远程 host",
      workspaceRoot: "/remote",
    }));
    const { deps, notify } = createDeps({ connectRemote });

    await handleConnect(["answra1-code"], deps);

    expect(connectRemote).toHaveBeenCalledWith({ code: "answra1-code", forceCode: false });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "success", text: expect.stringContaining("远程 host") }),
    );
  });

  it("re-prompts with --code", async () => {
    const connectRemote = vi.fn(async () => ({ label: "远程 host", workspaceRoot: "/remote" }));
    const { deps } = createDeps({ connectRemote });

    await handleConnect(["--code"], deps);

    expect(connectRemote).toHaveBeenCalledWith({ forceCode: true });
  });

  it("rejects extra arguments", async () => {
    const connectRemote = vi.fn();
    const { deps } = createDeps({ connectRemote });

    await expect(handleConnect(["a", "b"], deps)).rejects.toThrow("用法：/connect");
    expect(connectRemote).not.toHaveBeenCalled();
  });

  it("warns when the environment has no controller", async () => {
    const { deps, notify } = createDeps();

    await handleConnect([], deps);

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "当前环境未配置远程连接。", tone: "warning" }),
    );
  });
});

describe("/disconnect", () => {
  it("disconnects only when a remote target is active", async () => {
    const disconnectRemote = vi.fn(async () => {});
    const { deps, notify } = createDeps({
      disconnectRemote,
      activeRemoteTarget: () => ({ label: "远程 host", workspaceRoot: "/remote" }),
    });

    await handleDisconnect([], deps);

    expect(disconnectRemote).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "已断开远程，回到本机会话。" }),
    );
  });

  it("reports when no remote is connected", async () => {
    const disconnectRemote = vi.fn(async () => {});
    const { deps, notify } = createDeps({
      disconnectRemote,
      activeRemoteTarget: () => undefined,
    });

    await handleDisconnect([], deps);

    expect(disconnectRemote).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "当前没有连接远程 host。", tone: "info" }),
    );
  });
});
