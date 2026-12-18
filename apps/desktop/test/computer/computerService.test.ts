import type { ComputerExecuteResult, ComputerObservation } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import { ComputerService } from "../../src/main/computer/computerService";
import { ComputerPlatformError } from "../../src/main/computer/ports/computerPlatformAdapter";
import {
  clickCommand,
  createFakeComputerPlatformAdapter,
  jpegCapture,
  platformDisplay,
} from "./fakeComputerPlatformAdapter";

function createClock(start = 1_000) {
  let current = start;
  return {
    now: () => current,
    sleep: async (ms: number, signal: AbortSignal): Promise<void> => {
      if (signal.aborted) throw new Error("aborted");
      current += ms;
    },
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function createService(
  overrides: Parameters<typeof createFakeComputerPlatformAdapter>[0] = {},
  options: {
    readonly settleTimeoutMs?: number;
    readonly settlePollIntervalMs?: number;
    readonly guideOverlay?: {
      readonly show: (
        state: import("@answra/shared/schema").ComputerGuideState,
        display: import("../../src/main/computer/ports/computerPlatformAdapter").PlatformDisplay,
      ) => Promise<boolean>;
      readonly clear: () => void;
    };
  } = {},
) {
  const fake = createFakeComputerPlatformAdapter(overrides);
  const clock = createClock();
  const service = new ComputerService(fake.adapter, {
    now: clock.now,
    sleep: clock.sleep,
    settlePollIntervalMs: options.settlePollIntervalMs ?? 10,
    settleTimeoutMs: options.settleTimeoutMs ?? 80,
    settleRequiredStableFrames: 2,
    ...(options.guideOverlay ? { guideOverlay: options.guideOverlay } : {}),
  });
  return { service, state: fake.state, adapter: fake.adapter, clock };
}

function expectObservation(result: ComputerExecuteResult): ComputerObservation {
  if (!result.ok) throw new Error(`expected ok result, got ${result.code}: ${result.message}`);
  return result.observation;
}

async function observeDisplay(service: ComputerService): Promise<{ displayId: string }> {
  const observation = expectObservation(await service.execute({ method: "observe" }));
  return { displayId: observation.display.id };
}

describe("ComputerService observe", () => {
  it("shows only validated ComputerGuide scenes and clears them on dispose", async () => {
    const shown: unknown[] = [];
    let cleared = 0;
    const { service } = createService(
      {},
      {
        guideOverlay: {
          show: (state, display) => {
            shown.push({ state, display });
            return Promise.resolve(true);
          },
          clear: () => {
            cleared += 1;
          },
        },
      },
    );
    const observation = expectObservation(await service.execute({ method: "observe" }));
    const guideResult = await service.execute({
      method: "guide",
      displayId: observation.display.id,
      elements: [{ kind: "circle", x: 500, y: 500, radius: 30 }],
      ttlMs: 1_000,
    });
    expect(guideResult).toMatchObject({ ok: true, guide: { ttlMs: 1_000 } });
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ state: { displayId: observation.display.id } });
    const clearResult = await service.execute({
      method: "guide",
      displayId: observation.display.id,
      elements: [],
    });
    expect(clearResult).toMatchObject({ ok: true, guide: { elements: [] } });
    expect(cleared).toBe(1);
    service.dispose();
    expect(cleared).toBe(2);
  });

  it("fails closed if the host has not installed an overlay renderer", async () => {
    const { service } = createService();
    const observation = expectObservation(await service.execute({ method: "observe" }));

    await expect(
      service.execute({
        method: "guide",
        displayId: observation.display.id,
        elements: [{ kind: "circle", x: 500, y: 500, radius: 24 }],
      }),
    ).resolves.toMatchObject({ ok: false, code: "unavailable" });
    service.dispose();
  });

  it("clears a guide that finishes rendering after its tool call was cancelled", async () => {
    let markShowStarted: (() => void) | undefined;
    let finishShow: ((shown: boolean) => void) | undefined;
    const showStarted = new Promise<void>((resolve) => {
      markShowStarted = resolve;
    });
    const showResult = new Promise<boolean>((resolve) => {
      finishShow = resolve;
    });
    let cleared = 0;
    const { service } = createService(
      {},
      {
        guideOverlay: {
          show: () => {
            markShowStarted?.();
            return showResult;
          },
          clear: () => {
            cleared += 1;
          },
        },
      },
    );
    const observation = expectObservation(await service.execute({ method: "observe" }));
    const controller = new AbortController();
    const execution = service.execute(
      {
        method: "guide",
        displayId: observation.display.id,
        elements: [{ kind: "circle", x: 500, y: 500, radius: 24 }],
      },
      { signal: controller.signal },
    );

    await showStarted;
    controller.abort();
    finishShow?.(true);

    await expect(execution).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(cleared).toBe(1);
    service.dispose();
  });

  it("cropped observation returns the normalized region and passes the physical crop to capture", async () => {
    const { service, state } = createService();
    const observation = expectObservation(
      await service.execute({
        method: "observe",
        region: { x: 100, y: 100, width: 500, height: 500 },
      }),
    );
    expect(observation.region).toEqual({ x: 100, y: 100, width: 500, height: 500 });
    expect(state.captureCalls[0]?.options.region).toEqual({
      x: 100,
      y: 50,
      width: 500,
      height: 250,
    });
    expect(state.captureCalls[0]?.options.maxEdge).toBe(10_000);
  });

  it("keeps the native full-display frame size for screenshot-pixel actions", async () => {
    const display = platformDisplay({
      bounds: { x: 0, y: 0, width: 1_921, height: 1_201 },
    });
    const { service, state } = createService({
      displays: [display],
      capture: async () => jpegCapture({ width: 1_921, height: 1_201 }),
    });

    const observation = expectObservation(await service.execute({ method: "observe" }));
    expect(observation.screenshot).toMatchObject({ width: 1_921, height: 1_201 });
    expect(state.captureCalls[0]?.options.maxEdge).toBe(10_000);

    await service.execute(clickCommand({ displayId: observation.display.id }, { x: 447, y: 778 }));

    expect(state.clickCalls[0]?.point).toEqual({ x: 447, y: 778 });
    service.dispose();
  });

  it("observes the system primary display without inspecting windows", async () => {
    const primary = platformDisplay({ nativeId: "primary", isPrimary: true });
    const secondary = platformDisplay({
      nativeId: "secondary",
      isPrimary: false,
      bounds: { x: 1_000, y: 0, width: 1_000, height: 500 },
    });
    const { service, state } = createService({ displays: [secondary, primary] });

    const observation = expectObservation(await service.execute({ method: "observe" }));

    expect(observation.display.id).toBe("display-1");
    expect(state.captureCalls[0]?.display.nativeId).toBe("primary");
  });

  it("rejects observe target-window fields as invalid commands before touching the adapter", async () => {
    const { service, state } = createService();
    await expect(
      service.execute({ method: "observe", targetWindowId: "window-1" } as never),
    ).resolves.toMatchObject({ ok: false, code: "invalid-command" });
    await expect(
      service.execute({ method: "observe", expectedObservationId: "observation-1" } as never),
    ).resolves.toMatchObject({ ok: false, code: "invalid-command" });
    expect(state.captureCalls).toEqual([]);
  });
});

describe("ComputerService serial queue and cancellation", () => {
  it("serializes commands strictly in FIFO order", async () => {
    let releaseFirst: (() => void) | undefined;
    let firstStarted = false;
    const { service, state } = createService({
      capture: async () => {
        if (!firstStarted) {
          firstStarted = true;
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return jpegCapture();
      },
    });

    const first = service.execute({ method: "observe" });
    await Promise.resolve();
    const second = service.execute({ method: "observe" });
    await Promise.resolve();
    expect(state.captureCalls).toHaveLength(1);

    if (releaseFirst === undefined) throw new Error("first capture did not start");
    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);
    expect(state.captureCalls).toHaveLength(2);
  });

  it("cancels a queued command before it touches the adapter", async () => {
    let releaseFirst: (() => void) | undefined;
    let firstStarted = false;
    const { service, state } = createService({
      capture: async () => {
        if (!firstStarted) {
          firstStarted = true;
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return jpegCapture();
      },
    });

    const first = service.execute({ method: "observe" });
    await Promise.resolve();
    const controller = new AbortController();
    const queued = service.execute({ method: "observe" }, { signal: controller.signal });
    controller.abort();
    await expect(queued).resolves.toMatchObject({ ok: false, code: "cancelled" });

    if (releaseFirst === undefined) throw new Error("first capture did not start");
    releaseFirst();
    await expect(first).resolves.toMatchObject({ ok: true });
    await Promise.resolve();
    expect(state.captureCalls).toHaveLength(1);
  });

  it("aborts a running capture through the signal passed to the adapter", async () => {
    let captureSignal: AbortSignal | undefined;
    let captureStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      captureStarted = resolve;
    });
    const { service } = createService({
      capture: (_display, options) =>
        new Promise((_resolve, reject) => {
          captureSignal = options.signal;
          captureStarted?.();
          options.signal?.addEventListener("abort", () => reject(new Error("capture aborted")), {
            once: true,
          });
        }),
    });
    const controller = new AbortController();
    const pending = service.execute({ method: "observe" }, { signal: controller.signal });
    await started;
    controller.abort();
    await expect(pending).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(captureSignal?.aborted).toBe(true);
  });

  it("dispose cancels running and queued work and rejects later calls", async () => {
    let captureSignal: AbortSignal | undefined;
    let captureStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      captureStarted = resolve;
    });
    const { service } = createService({
      capture: (_display, options) =>
        new Promise((_resolve, reject) => {
          captureSignal = options.signal;
          captureStarted?.();
          options.signal?.addEventListener("abort", () => reject(new Error("capture aborted")), {
            once: true,
          });
        }),
    });
    const running = service.execute({ method: "observe" });
    await started;
    const queued = service.execute({ method: "observe" });
    service.dispose();
    await expect(running).resolves.toMatchObject({ ok: false, code: "cancelled" });
    await expect(queued).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(captureSignal?.aborted).toBe(true);
  });
});

describe("ComputerService generic screen actions", () => {
  it("maps screenshot pixel coordinates to the primary display physical pixels", async () => {
    const { service, state } = createService({
      capture: async () => jpegCapture({ width: 1_920, height: 1_080 }),
    });
    const target = await observeDisplay(service);
    await expect(service.execute(clickCommand(target, { x: 960, y: 540 }))).resolves.toMatchObject({
      ok: true,
    });
    expect(state.clickCalls[0]?.point).toEqual({ x: 500, y: 250 });
  });

  it("rejects stale display ids before injection", async () => {
    const { service, state } = createService({
      displays: [
        platformDisplay(),
        platformDisplay({
          nativeId: "d2",
          isPrimary: false,
          bounds: { x: 1_000, y: 0, width: 1_000, height: 500 },
        }),
      ],
    });
    const target = await observeDisplay(service);

    await expect(
      service.execute(clickCommand({ displayId: "display-999" }, { x: 1, y: 1 })),
    ).resolves.toMatchObject({ ok: false, code: "action-failed" });
    expect(state.clickCalls).toEqual([]);

    state.displays = [platformDisplay({ nativeId: "d2" })];
    await expect(service.execute(clickCommand(target, { x: 1, y: 1 }))).resolves.toMatchObject({
      ok: false,
      code: "action-failed",
    });
    expect(state.clickCalls).toEqual([]);
  });

  it("dispatches move, scroll, type and key primitives by display and current keyboard focus", async () => {
    const { service, state } = createService({
      capture: async () => jpegCapture({ width: 1_000, height: 500 }),
    });
    const target = await observeDisplay(service);

    await expect(
      service.execute({
        method: "move",
        ...target,
        x: 250,
        y: 250,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.moveCalls[0]?.point).toEqual({ x: 250, y: 250 });

    await expect(
      service.execute({
        method: "scroll",
        ...target,
        x: 500,
        y: 250,
        deltaX: -120,
        deltaY: 240,
        modifiers: ["ctrl"],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.scrollCalls[0]?.options).toMatchObject({
      deltaX: -120,
      deltaY: 240,
      modifiers: ["ctrl"],
    });
    expect(state.scrollCalls[0]?.options.point).toEqual({ x: 500, y: 250 });

    await expect(
      service.execute({
        method: "scroll",
        ...target,
        deltaY: -120,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.scrollCalls[1]?.options.point).toBeUndefined();
    expect(state.scrollCalls[1]?.options.modifiers).toBeUndefined();

    await expect(
      service.execute({ method: "type", ...target, text: "hello" }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.typeCalls[0]?.text).toBe("hello");

    await expect(
      service.execute({ method: "key", ...target, keys: ["ctrl", "a"] }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.keyCalls[0]?.keys).toEqual(["ctrl", "a"]);
  });

  it("rejects invalid commands and obsolete window-target fields before touching the adapter", async () => {
    const { service } = createService();
    const invalidRange = await service.execute({
      method: "click",
      displayId: "display-1",
      x: 10_001,
      y: 0,
    } as never);
    expect(invalidRange).toMatchObject({ ok: false, code: "invalid-command" });
    const targetField = await service.execute({
      method: "click",
      displayId: "display-1",
      targetWindowId: "window-1",
      x: 1,
      y: 2,
    } as never);
    expect(targetField).toMatchObject({ ok: false, code: "invalid-command" });
    const focusMethod = await service.execute({
      method: "focus",
      targetWindowId: "window-1",
    } as never);
    expect(focusMethod).toMatchObject({ ok: false, code: "invalid-command" });
  });
});

describe("ComputerService bounded settle wait and capture errors", () => {
  it("waits for consecutive stable low-resolution frames before final capture", async () => {
    const { service, state } = createService();
    const target = await observeDisplay(service);
    state.captureCalls.length = 0;

    const observation = expectObservation(
      await service.execute(clickCommand(target, { x: 500, y: 500 })),
    );

    expect(observation.stable).toBe(true);
    expect(observation.settleWaitMs).toBe(10);
    expect(observation.actionStartedAt).toBeLessThanOrEqual(observation.actionCompletedAt);
    expect(observation.screenshot.width).toBe(64);
    expect(observation.screenshot.height).toBe(36);
    expect(state.captureCalls).toHaveLength(3);
    expect(state.captureCalls[0]?.options).toMatchObject({ maxEdge: 256, quality: 40 });
    expect(state.captureCalls[2]?.options).toMatchObject({ maxEdge: 10_000, quality: 75 });
  });

  it("returns stable=false with the latest frame when the screen never settles", async () => {
    let frame = 0;
    const { service, state } = createService(
      {
        capture: async () => {
          frame += 1;
          return jpegCapture({ base64: Buffer.from(`frame-${frame}`).toString("base64") });
        },
      },
      { settleTimeoutMs: 30, settlePollIntervalMs: 10 },
    );
    const target = await observeDisplay(service);
    state.captureCalls.length = 0;
    frame = 0;

    const observation = expectObservation(
      await service.execute(clickCommand(target, { x: 500, y: 500 })),
    );

    expect(observation.stable).toBe(false);
    expect(observation.settleWaitMs).toBe(30);
    expect(state.captureCalls).toHaveLength(5);
  });

  it("normalizes capture failures into capture-failed", async () => {
    const { service } = createService({
      capture: async () => {
        throw new Error("capture boom");
      },
    });

    await expect(service.execute({ method: "observe" })).resolves.toEqual({
      ok: false,
      code: "capture-failed",
      message: "capture boom",
    });
  });

  it("rejects malformed platform captures", async () => {
    const { service } = createService({
      capture: async () => jpegCapture({ width: 0 }),
    });
    await expect(service.execute({ method: "observe" })).resolves.toMatchObject({
      ok: false,
      code: "capture-failed",
    });
  });

  it("keeps the empty-display failure structured", async () => {
    const { service } = createService({ displays: [] });
    await expect(service.execute({ method: "observe" })).resolves.toMatchObject({
      ok: false,
      code: "capture-failed",
    });
  });
});

describe("ComputerService launch-app", () => {
  it("launches and observes the primary display without window discovery", async () => {
    const { service, state } = createService();
    const observation = expectObservation(
      await service.execute({ method: "launch-app", target: "notepad.exe" }),
    );
    expect(state.launchCalls).toEqual([{ target: "notepad.exe", args: undefined }]);
    expect(observation.display.id).toBe("display-1");
  });

  it("maps launch errors to launch-failed", async () => {
    const { service } = createService({
      launch: async () => {
        throw new ComputerPlatformError("launch-failed", "启动应用失败：not found");
      },
    });
    await expect(
      service.execute({ method: "launch-app", target: "missing.exe" }),
    ).resolves.toMatchObject({ ok: false, code: "launch-failed" });
  });
});

describe("ComputerService action sequences", () => {
  it("runs sequence steps in order in one slot and returns one final observation with step timings", async () => {
    const { service, state } = createService({
      capture: async () => jpegCapture({ width: 1_000, height: 500 }),
    });
    const target = await observeDisplay(service);
    state.captureCalls.length = 0;

    const observation = expectObservation(
      await service.execute({
        method: "sequence",
        ...target,
        steps: [
          { method: "click", x: 500, y: 250 },
          { method: "type", text: "hello" },
          { method: "key", keys: ["enter"] },
        ],
      }),
    );

    expect(state.clickCalls).toHaveLength(1);
    expect(state.clickCalls[0]?.point).toEqual({ x: 500, y: 250 });
    expect(state.typeCalls).toHaveLength(1);
    expect(state.typeCalls[0]?.text).toBe("hello");
    expect(state.keyCalls).toHaveLength(1);
    expect(state.keyCalls[0]?.keys).toEqual(["enter"]);
    expect(observation.steps?.map((step) => step.method)).toEqual(["click", "type", "key"]);
    expect(observation.steps?.map((step) => step.index)).toEqual([0, 1, 2]);
    for (const step of observation.steps ?? []) {
      expect(step.actionStartedAt).toBeLessThanOrEqual(step.actionCompletedAt);
      expect(step.actionStartedAt).toBeGreaterThanOrEqual(observation.actionStartedAt);
      expect(step.actionCompletedAt).toBeLessThanOrEqual(observation.actionCompletedAt);
    }
    expect(observation.actionStartedAt).toBe(observation.steps?.[0]?.actionStartedAt);
    expect(observation.actionCompletedAt).toBe(observation.steps?.at(-1)?.actionCompletedAt);
    expect(observation.observationId).toBe("observation-2");
    expect(observation.frameFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(state.captureCalls).toHaveLength(3);
    expect(state.captureCalls[0]?.options).toMatchObject({ maxEdge: 256, quality: 40 });
    expect(state.captureCalls[2]?.options).toMatchObject({ maxEdge: 10_000, quality: 75 });
  });

  it("runs a sequence at screenshot pixel coordinates", async () => {
    const { service, state } = createService({
      capture: async () => jpegCapture({ width: 1_000, height: 500 }),
    });
    const observed = expectObservation(await service.execute({ method: "observe" }));

    await expect(
      service.execute({
        method: "sequence",
        displayId: observed.display.id,
        steps: [
          { method: "click", x: 10, y: 10 },
          { method: "key", keys: ["enter"] },
        ],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.clickCalls[0]?.point).toEqual({ x: 10, y: 10 });
    expect(state.keyCalls[0]?.keys).toEqual(["enter"]);
  });

  it("keeps a sequence in one queue slot so another command cannot interleave", async () => {
    let release: (() => void) | undefined;
    let captureCount = 0;
    const { service, state } = createService({
      capture: async () => {
        captureCount += 1;
        if (captureCount === 2) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return jpegCapture();
      },
    });
    const target = await observeDisplay(service);
    const sequence = service.execute({
      method: "sequence",
      ...target,
      steps: [
        { method: "click", x: 10, y: 10 },
        { method: "key", keys: ["enter"] },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const queued = service.execute(clickCommand(target, { x: 20, y: 20 }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(state.clickCalls).toHaveLength(1);

    if (release === undefined) throw new Error("sequence settle capture did not start");
    release();
    await expect(sequence).resolves.toMatchObject({ ok: true });
    await expect(queued).resolves.toMatchObject({ ok: true });
    expect(state.clickCalls).toHaveLength(2);
  });

  it("stops at the first failing step without retrying or capturing a final observation", async () => {
    const { service, state, adapter } = createService();
    const target = await observeDisplay(service);
    adapter.typeText = async () => {
      throw new ComputerPlatformError("action-failed", "type boom");
    };
    state.captureCalls.length = 0;

    const result = await service.execute({
      method: "sequence",
      ...target,
      steps: [
        { method: "click", x: 1, y: 2 },
        { method: "type", text: "x" },
        { method: "key", keys: ["enter"] },
      ],
    });

    expect(result).toMatchObject({
      ok: false,
      code: "action-failed",
      message: "type boom",
      completedSteps: 1,
      failedStepIndex: 1,
    });
    if (result.ok) throw new Error("expected failure");
    expect(result.steps).toHaveLength(1);
    expect(result.steps?.[0]).toMatchObject({ index: 0, method: "click" });
    expect(state.clickCalls).toHaveLength(1);
    expect(state.typeCalls).toHaveLength(0);
    expect(state.keyCalls).toHaveLength(0);
    expect(state.captureCalls).toHaveLength(0);
  });

  it("aborts between steps and reports completed progress", async () => {
    const { service, state, adapter } = createService();
    const target = await observeDisplay(service);
    const controller = new AbortController();
    const originalClick = adapter.click.bind(adapter);
    adapter.click = (point, options) => {
      originalClick(point, options);
      controller.abort();
    };
    state.captureCalls.length = 0;

    const result = await service.execute(
      {
        method: "sequence",
        ...target,
        steps: [
          { method: "click", x: 1, y: 2 },
          { method: "type", text: "x" },
        ],
      },
      { signal: controller.signal },
    );

    expect(result).toMatchObject({ ok: false, code: "cancelled", completedSteps: 1 });
    if (result.ok) throw new Error("expected cancellation");
    expect(result.failedStepIndex).toBeUndefined();
    expect(result.steps).toHaveLength(1);
    expect(state.typeCalls).toHaveLength(0);
    expect(state.captureCalls).toHaveLength(0);
  });

  it("rejects a sequence with a stale display before injecting any step", async () => {
    const { service, state } = createService();
    const target = await observeDisplay(service);
    state.displays = [platformDisplay({ nativeId: "d2" })];
    state.clickCalls.length = 0;

    const result = await service.execute({
      method: "sequence",
      displayId: target.displayId,
      steps: [{ method: "click", x: 1, y: 2 }],
    });

    expect(result).toMatchObject({
      ok: false,
      code: "action-failed",
      completedSteps: 0,
      failedStepIndex: 0,
    });
    expect(state.clickCalls).toEqual([]);
  });

  it("rejects an invalid sequence before touching the adapter", async () => {
    const { service } = createService();
    const empty = await service.execute({
      method: "sequence",
      displayId: "display-1",
      steps: [],
    } as never);
    expect(empty).toMatchObject({ ok: false, code: "invalid-command" });
    const targeted = await service.execute({
      method: "sequence",
      displayId: "display-1",
      targetWindowId: "window-1",
      steps: [{ method: "key", keys: ["enter"] }],
    } as never);
    expect(targeted).toMatchObject({ ok: false, code: "invalid-command" });
  });
});

describe("ComputerService input release", () => {
  it("releases synthetic inputs when an action fails", async () => {
    const { service, state, adapter } = createService();
    const target = await observeDisplay(service);
    adapter.typeText = async () => {
      throw new ComputerPlatformError("action-failed", "type boom");
    };
    const before = state.releaseCalls;
    await expect(service.execute({ method: "type", ...target, text: "x" })).resolves.toMatchObject({
      ok: false,
      code: "action-failed",
      message: "type boom",
    });
    expect(state.releaseCalls).toBeGreaterThan(before);
  });

  it("aborts an in-flight async typeText, releases inputs and reports cancelled", async () => {
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const { service, state, adapter } = createService();
    const target = await observeDisplay(service);
    let receivedSignal: AbortSignal | undefined;
    adapter.typeText = (_text, options) =>
      new Promise<void>((_resolve, reject) => {
        receivedSignal = options?.signal;
        options?.signal?.addEventListener(
          "abort",
          () => reject(new ComputerPlatformError("cancelled", "桌面命令已取消")),
          { once: true },
        );
        markStarted?.();
      });
    const before = state.releaseCalls;
    const controller = new AbortController();
    const pending = service.execute(
      { method: "type", ...target, text: "hello" },
      { signal: controller.signal },
    );
    await started;
    controller.abort();
    await expect(pending).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(state.releaseCalls).toBeGreaterThan(before);
  });

  it("releases synthetic inputs on dispose and refuses later commands", async () => {
    const { service, state } = createService();
    const before = state.releaseCalls;
    service.dispose();
    expect(state.releaseCalls).toBe(before + 1);
    await expect(service.execute({ method: "observe" })).resolves.toMatchObject({
      ok: false,
      code: "cancelled",
    });
  });
});
