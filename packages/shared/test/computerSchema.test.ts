import { describe, expect, it } from "vitest";
import {
  COMPUTER_COORDINATE_MAX,
  COMPUTER_KEY_CHORD_MAX_KEYS,
  COMPUTER_LAUNCH_ARGS_MAX_COUNT,
  COMPUTER_SEQUENCE_MAX_STEPS,
  COMPUTER_TEXT_MAX_CHARS,
  computerExecuteCommandSchema,
  computerExecuteResultSchema,
  computerObservationSchema,
} from "../src/schema";

const display = {
  id: "display-1",
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  scaleFactor: 1,
};

const foreground = {
  id: "window-1",
  title: "Notepad",
  processName: "notepad.exe",
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  isForeground: true,
};

const target = { displayId: display.id };
const frameFingerprint = "a".repeat(64);

function observation(overrides: Record<string, unknown> = {}) {
  return {
    observationId: "observation-1",
    frameFingerprint,
    actionStartedAt: 1_000,
    actionCompletedAt: 1_010,
    capturedAt: 1_030,
    settleWaitMs: 12,
    captureMs: 8,
    stable: true,
    display,
    foreground: "other",
    activeWindow: foreground,
    screenshot: { mediaType: "image/jpeg", base64: "QUJD", width: 1280, height: 720 },
    ...overrides,
  };
}

describe("computer execute command schema", () => {
  it("accepts every frozen desktop command shape", () => {
    const commands = [
      { method: "observe" },
      { method: "observe", listWindows: true },
      { method: "observe", region: { x: 100, y: 100, width: 500, height: 400 } },
      { method: "move", ...target, x: 0, y: COMPUTER_COORDINATE_MAX },
      { method: "click", ...target, x: 500, y: 250, button: "right", count: 2 },
      { method: "scroll", ...target, x: 500, y: 500, deltaX: -120, deltaY: 120 },
      { method: "scroll", ...target, deltaY: -120 },
      { method: "scroll", ...target, deltaY: 120, modifiers: ["ctrl"] },
      { method: "scroll", ...target, deltaX: 240, deltaY: 0, modifiers: ["shift", "alt"] },
      { method: "type", ...target, text: "hello" },
      { method: "key", ...target, keys: ["ctrl", "c"] },
      {
        method: "sequence",
        ...target,
        steps: [
          { method: "click", x: 500, y: 250 },
          { method: "scroll", x: 500, y: 250, deltaY: -120, modifiers: ["ctrl"] },
          { method: "type", text: "hello" },
          { method: "key", keys: ["enter"] },
        ],
      },
      { method: "launch-app", target: "notepad.exe" },
      { method: "launch-app", target: "notepad.exe", args: ["a.txt"] },
      {
        method: "guide",
        displayId: display.id,
        elements: [
          { kind: "circle", x: 500, y: 500, radius: 40 },
          { kind: "arrow", from: { x: 10, y: 20 }, to: { x: 300, y: 400 } },
          {
            kind: "path",
            points: [
              { x: 0, y: 0 },
              { x: 1000, y: 1000 },
            ],
          },
          { kind: "label", x: 400, y: 300, text: "目标位置" },
        ],
        ttlMs: 2_000,
      },
      { method: "guide", displayId: display.id, elements: [] },
    ];

    for (const command of commands) {
      expect(computerExecuteCommandSchema.safeParse(command).success, JSON.stringify(command)).toBe(
        true,
      );
    }
  });

  it("rejects arbitrary RPC methods, extra fields and out-of-range inputs", () => {
    const invalid = [
      { method: "shell", script: "whoami" },
      {
        method: "guide",
        displayId: display.id,
        elements: [{ kind: "circle", x: COMPUTER_COORDINATE_MAX + 1, y: 0, radius: 1 }],
      },
      {
        method: "guide",
        displayId: display.id,
        elements: [{ kind: "label", x: 1, y: 2, text: "" }],
      },
      { method: "observe", extra: true },
      { method: "move", x: -1, y: 0 },
      { method: "focus", targetWindowId: foreground.id },
      { method: "move", ...target, targetWindowId: foreground.id, x: 0, y: 0 },
      { method: "move", ...target, x: COMPUTER_COORDINATE_MAX + 1, y: 0 },
      { method: "click", ...target, x: 1, y: 1, count: 3 },
      { method: "scroll", ...target, deltaY: 10_001 },
      { method: "scroll", ...target, deltaY: 100 },
      { method: "scroll", ...target, deltaY: 120, modifiers: [] },
      { method: "scroll", ...target, deltaY: 120, modifiers: ["ctrl", "ctrl"] },
      { method: "scroll", ...target, deltaY: 120, modifiers: ["meta"] },
      { method: "click", ...target, x: 1, y: 2, modifiers: ["ctrl"] },
      { method: "observe", region: { x: 900, y: 0, width: 200, height: 100 } },
      { method: "observe", region: { x: 0, y: 0, width: 0, height: 100 } },
      { method: "observe", region: { x: 0, y: 0, width: 100 } },
      { method: "observe", region: { x: 0, y: 0, width: 100, height: 100, extra: 1 } },
      { method: "observe", targetWindowId: foreground.id },
      { method: "observe", expectedObservationId: "observation-1" },
      { method: "type", ...target, text: "" },
      { method: "type", ...target, text: "x".repeat(COMPUTER_TEXT_MAX_CHARS + 1) },
      { method: "key", ...target, keys: [] },
      { method: "key", ...target, keys: Array(COMPUTER_KEY_CHORD_MAX_KEYS + 1).fill("ctrl") },
      { method: "key", ...target, keys: ["ctrl;rm"] },
      { method: "sequence", ...target, steps: [] },
      {
        method: "sequence",
        ...target,
        steps: Array(COMPUTER_SEQUENCE_MAX_STEPS + 1).fill({ method: "key", keys: ["enter"] }),
      },
      {
        method: "sequence",
        ...target,
        steps: [{ method: "observe" }],
      },
      {
        method: "sequence",
        ...target,
        steps: [{ method: "sequence", steps: [{ method: "key", keys: ["enter"] }] }],
      },
      {
        method: "sequence",
        ...target,
        steps: [{ method: "click", displayId: display.id, x: 1, y: 2 }],
      },
      { method: "sequence", steps: [{ method: "key", keys: ["enter"] }] },
      { method: "click", ...target, expectedObservationId: "observation-1", x: 1, y: 2 },
      { method: "click", ...target, targetWindowId: foreground.id, x: 1, y: 2 },
      { method: "launch-app", target: "" },
      {
        method: "launch-app",
        target: "x.exe",
        args: Array(COMPUTER_LAUNCH_ARGS_MAX_COUNT + 1).fill("a"),
      },
    ];

    for (const command of invalid) {
      expect(computerExecuteCommandSchema.safeParse(command).success, JSON.stringify(command)).toBe(
        false,
      );
    }
  });

  it("requires input actions to bind only an opaque display, never a target window", () => {
    for (const command of [
      { method: "move", x: 1, y: 2 },
      { method: "click", x: 1, y: 2 },
      { method: "scroll", deltaY: 120 },
      { method: "type", text: "a" },
      { method: "key", keys: ["enter"] },
      { method: "sequence", steps: [{ method: "key", keys: ["enter"] }] },
    ]) {
      expect(computerExecuteCommandSchema.safeParse(command).success).toBe(false);
    }
    expect(
      computerExecuteCommandSchema.safeParse({
        method: "click",
        displayId: "display 1",
        x: 1,
        y: 2,
      }).success,
    ).toBe(false);
    expect(
      computerExecuteCommandSchema.safeParse({
        method: "click",
        displayId: "display-1",
        targetWindowId: "window-1",
        x: 1,
        y: 2,
      }).success,
    ).toBe(false);
  });
});

describe("computer execute result schema", () => {
  it("accepts a successful observation with optional window list and region", () => {
    expect(
      computerExecuteResultSchema.safeParse({ ok: true, observation: observation() }).success,
    ).toBe(true);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: true,
        observation: observation({
          region: { x: 100, y: 100, width: 500, height: 400 },
        }),
      }).success,
    ).toBe(true);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: true,
        observation: observation({
          region: { x: 900, y: 0, width: 200, height: 100 },
        }),
      }).success,
    ).toBe(false);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: true,
        observation: observation({
          windows: [foreground],
        }),
      }).success,
    ).toBe(true);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: true,
        observation: observation({
          steps: [
            {
              index: 0,
              method: "click",
              actionStartedAt: 1_000,
              actionCompletedAt: 1_004,
            },
            {
              index: 1,
              method: "type",
              actionStartedAt: 1_004,
              actionCompletedAt: 1_010,
            },
          ],
        }),
      }).success,
    ).toBe(true);
  });

  it("accepts structured failures with optional sequence progress", () => {
    expect(
      computerExecuteResultSchema.safeParse({
        ok: false,
        code: "action-failed",
        message: "焦点窗口已变化",
      }).success,
    ).toBe(true);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: false,
        code: "action-failed",
        message: "焦点窗口已变化",
        completedSteps: 1,
        failedStepIndex: 1,
        steps: [{ index: 0, method: "click", actionStartedAt: 1_000, actionCompletedAt: 1_002 }],
      }).success,
    ).toBe(true);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: false,
        code: "not-a-code",
        message: "x",
      }).success,
    ).toBe(false);
    expect(
      computerExecuteResultSchema.safeParse({
        ok: false,
        code: "action-failed",
        message: "x",
        failedStepIndex: COMPUTER_SEQUENCE_MAX_STEPS,
      }).success,
    ).toBe(false);
  });

  it("rejects negative timings, missing screenshots/displays/metadata and extra fields", () => {
    expect(computerObservationSchema.safeParse(observation({ actionStartedAt: -1 })).success).toBe(
      false,
    );
    expect(computerObservationSchema.safeParse(observation({ stale: true })).success).toBe(false);
    expect(
      computerObservationSchema.safeParse(observation({ frameFingerprint: "not-a-hash" })).success,
    ).toBe(false);
    for (const key of ["observationId", "frameFingerprint", "screenshot", "display"]) {
      const withoutKey = Object.fromEntries(
        Object.entries(observation()).filter(([candidate]) => candidate !== key),
      );
      expect(computerObservationSchema.safeParse(withoutKey).success).toBe(false);
    }
    expect(
      computerObservationSchema.safeParse(observation({ display: { ...display, scaleFactor: 0 } }))
        .success,
    ).toBe(false);
  });
});
