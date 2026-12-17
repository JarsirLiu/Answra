import type { ComputerExecuteCommand, ComputerObservation } from "@answra/shared/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createComputerPortBridge } from "../../src/computer";
import type { AgentFrame } from "../../src/worker/protocol";

const TARGET = { displayId: "display-1" } as const;

function moveCommand(x = 1, y = 2): ComputerExecuteCommand {
  return { method: "move", ...TARGET, x, y };
}

function observation(overrides: Partial<ComputerObservation> = {}): ComputerObservation {
  return {
    observationId: "observation-1",
    frameFingerprint: "0".repeat(64),
    actionStartedAt: 1_000,
    actionCompletedAt: 1_010,
    capturedAt: 1_030,
    settleWaitMs: 12,
    captureMs: 8,
    stable: true,
    display: { id: "display-1", bounds: { x: 0, y: 0, width: 1_280, height: 720 }, scaleFactor: 1 },
    foreground: "none",
      activeWindow: null,
    screenshot: { mediaType: "image/jpeg", base64: "QUJD", width: 1, height: 1 },
    ...overrides,
  };
}

function setup() {
  const frames: AgentFrame[] = [];
  const bridge = createComputerPortBridge({ send: (frame) => frames.push(frame) });
  return { bridge, frames };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("computer port adapter", () => {
  it("sends a narrow computer-execute frame and correlates the result by id", async () => {
    const { bridge, frames } = setup();
    const pending = bridge.port.execute({ method: "click", ...TARGET, x: 100, y: 200 });

    const request = frames[0];
    if (request?.type !== "computer-execute") throw new Error("missing computer-execute frame");
    expect(request.version).toBe(1);
    expect(request.id).toBe("computer-1");
    expect(request.command).toEqual({ method: "click", ...TARGET, x: 100, y: 200 });

    bridge.resolve({
      id: "unrelated-id",
      type: "computer-execute-result",
      result: { ok: false, code: "cancelled", message: "stale" },
    });
    bridge.resolve({
      id: request.id,
      type: "computer-execute-result",
      result: { ok: true, observation: observation() },
    });

    await expect(pending).resolves.toEqual({ ok: true, observation: observation() });
  });

  it("passes structured failures through unchanged", async () => {
    const { bridge, frames } = setup();
    const pending = bridge.port.execute({ method: "key", ...TARGET, keys: ["enter"] });
    const request = frames[0];
    if (request?.type !== "computer-execute") throw new Error("missing computer-execute frame");
    const failure = {
      ok: false,
      code: "action-failed",
      message: "焦点窗口已变化",
    } as const;
    bridge.resolve({ id: request.id, type: "computer-execute-result", result: failure });

    await expect(pending).resolves.toEqual(failure);
  });

  it("notifies desktop cancellation on timeout, abort and close without hanging", async () => {
    vi.useFakeTimers();
    const { bridge, frames } = setup();

    const timeoutPromise = bridge.port.execute(moveCommand(1, 2));
    const timeoutExpectation = expect(timeoutPromise).resolves.toMatchObject({
      ok: false,
      code: "timeout",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await timeoutExpectation;
    const timeoutRequest = frames[0];
    if (timeoutRequest?.type !== "computer-execute") {
      throw new Error("missing computer-execute frame");
    }
    expect(frames).toContainEqual({
      version: 1,
      type: "computer-execute-cancel",
      id: timeoutRequest.id,
    });

    const controller = new AbortController();
    const abortFramesBefore = frames.length;
    const abortPromise = bridge.port.execute(moveCommand(1, 2), { signal: controller.signal });
    controller.abort();
    await expect(abortPromise).resolves.toMatchObject({ ok: false, code: "cancelled" });
    const abortRequest = frames[abortFramesBefore];
    if (abortRequest?.type !== "computer-execute") {
      throw new Error("missing computer-execute frame");
    }
    expect(frames[abortFramesBefore + 1]).toEqual({
      version: 1,
      type: "computer-execute-cancel",
      id: abortRequest.id,
    });

    const preAborted = new AbortController();
    preAborted.abort();
    const frameCountBefore = frames.length;
    await expect(
      bridge.port.execute(moveCommand(1, 2), { signal: preAborted.signal }),
    ).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(frames).toHaveLength(frameCountBefore);

    const closeFramesBefore = frames.length;
    const closedPromise = bridge.port.execute(moveCommand(1, 2));
    const closeRequest = frames[closeFramesBefore];
    if (closeRequest?.type !== "computer-execute") {
      throw new Error("missing computer-execute frame");
    }
    bridge.close();
    await expect(closedPromise).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(frames[closeFramesBefore + 1]).toEqual({
      version: 1,
      type: "computer-execute-cancel",
      id: closeRequest.id,
    });
    const afterCloseFrames = frames.length;
    await expect(bridge.port.execute(moveCommand(1, 2))).resolves.toMatchObject({
      ok: false,
      code: "cancelled",
    });
    expect(frames).toHaveLength(afterCloseFrames);
  });

  it("turns a transport.send failure into unavailable", async () => {
    const bridge = createComputerPortBridge({
      send: () => {
        throw new Error("port closed");
      },
    });
    await expect(bridge.port.execute({ method: "observe" })).resolves.toMatchObject({
      ok: false,
      code: "unavailable",
    });
  });
});


