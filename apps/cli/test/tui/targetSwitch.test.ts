import { describe, expect, it, vi } from "vitest";
import { TuiViewStore } from "../../src/tui/app/viewStore";
import type { TuiTarget } from "../../src/tui/targets/target";
import { createSession, start, tick } from "./runTuiHarness";

describe("TUI target switching", () => {
  it("prompts for a hidden connection code and routes messages to the remote target", async () => {
    const { session } = createSession();
    const store = new TuiViewStore();
    const remoteController = {
      submit: vi.fn(),
      cancel: vi.fn(() => false),
      runtime: () => ({ runActive: false, activeRunActive: false, compactionActive: false }),
    };
    const remoteTarget = {
      kind: "remote",
      info: { label: "远程 host", workspaceRoot: "/remote" },
      controller: remoteController,
      activate: vi.fn(async () => {
        store.setTarget({ label: "远程 host", workspaceRoot: "/remote" });
      }),
      dispose: vi.fn(async () => {}),
    } as unknown as TuiTarget;
    const requested: string[] = [];
    const connectRemote = vi.fn(async (_input, requestCode) => {
      requested.push(await requestCode("输入远程连接码："));
      return remoteTarget;
    });

    const { props } = await start(
      session,
      store,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      connectRemote,
    );

    props.onSubmit("/connect");
    await tick();
    expect(store.getSnapshot().secretPrompt).toBe("输入远程连接码：");

    props.onSubmit("answra1-code");
    await tick();
    expect(requested).toEqual(["answra1-code"]);
    expect(store.getSnapshot().targetLabel).toBe("远程 host");
    expect(store.getSnapshot().secretPrompt).toBeUndefined();

    props.onSubmit("hello");
    await tick();
    expect(remoteController.submit).toHaveBeenCalledWith("hello", []);

    props.onSubmit("/disconnect");
    await tick();
    expect(remoteTarget.dispose).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().targetLabel).toBeUndefined();
    expect(remoteController.submit).toHaveBeenCalledTimes(1);
  });
});
