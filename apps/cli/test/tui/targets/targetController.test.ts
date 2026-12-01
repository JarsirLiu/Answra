import { describe, expect, it, vi } from "vitest";
import type { TuiTarget } from "../../../src/tui/targets/target";
import { TuiTargetController } from "../../../src/tui/targets/targetController";

function target(
  kind: "local" | "remote",
  runtime = { runActive: false, activeRunActive: false, compactionActive: false },
  activate = vi.fn(async () => {}),
): TuiTarget {
  return {
    kind,
    info: { label: kind, workspaceRoot: `/${kind}` },
    activate,
    dispose: vi.fn(async () => {}),
    controller: { runtime: () => runtime } as unknown as TuiTarget["controller"],
  } as unknown as TuiTarget;
}

describe("TuiTargetController", () => {
  it("switches the active target and activates it", async () => {
    const local = target("local");
    const remote = target("remote");
    const controller = new TuiTargetController(local);

    await controller.switchTo(remote);

    expect(controller.target).toBe(remote);
    expect(remote.activate).toHaveBeenCalledTimes(1);
  });

  it("refuses to switch while a run is active", async () => {
    const local = target("local", {
      runActive: true,
      activeRunActive: true,
      compactionActive: false,
    });
    const remote = target("remote");
    const controller = new TuiTargetController(local);

    await expect(controller.switchTo(remote)).rejects.toThrow("当前有运行或排队中的消息");
    expect(controller.target).toBe(local);
    expect(remote.activate).not.toHaveBeenCalled();
  });

  it("rolls back when activation fails", async () => {
    const local = target("local");
    const remote = target(
      "remote",
      { runActive: false, activeRunActive: false, compactionActive: false },
      vi.fn(async () => {
        throw new Error("boom");
      }),
    );
    const controller = new TuiTargetController(local);

    await expect(controller.switchTo(remote)).rejects.toThrow("boom");
    expect(controller.target).toBe(local);
  });
});
