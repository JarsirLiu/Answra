import type { ComputerObservation } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import {
  createFakeComputerExecutionPort,
  FAKE_DESKTOP_DISPLAY,
  FAKE_DESKTOP_SCREENSHOT,
} from "../../src/computer";
import { createComputerTools } from "../../src/computer/tools";
import { formatComputerObservation } from "../../src/computer/tools/format";
import {
  clearPendingImages,
  formatPendingImagesText,
  takePendingImages,
} from "../../src/core/attachment/pendingImages";
import type { ToolContext } from "../../src/core/tool/contracts";
import { executeToolCall } from "../../src/core/tool/executor/executeToolCall";

function context(sessionId: string, overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    toolCallId: "call_1",
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run_1",
    sessionId,
    ...overrides,
  };
}

function uniqueSession(label: string): string {
  return `${label}_${Math.random().toString(36).slice(2)}`;
}

describe("computer tools", () => {
  it("registers three tools with serial/timing guidance and read/write metadata", () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);

    expect(tools.observe.id).toBe("computer.observe");
    expect(tools.observe.metadata.name).toBe("ComputerObserve");
    expect(tools.observe.metadata.readOnly).toBe(true);
    expect(tools.observe.metadata.destructive).toBe(false);

    expect(tools.act.id).toBe("computer.act");
    expect(tools.act.metadata.name).toBe("ComputerAct");
    expect(tools.act.metadata.readOnly).toBe(false);
    expect(tools.act.metadata.destructive).toBe(true);

    expect(tools.app.id).toBe("computer.app");
    expect(tools.app.metadata.name).toBe("ComputerApp");
    expect(tools.app.metadata.readOnly).toBe(false);
    expect(tools.app.metadata.destructive).toBe(true);

    expect(tools.guide.id).toBe("computer.guide");
    expect(tools.guide.metadata.name).toBe("ComputerGuide");
    expect(tools.guide.metadata.destructive).toBe(false);
    expect(tools.guide.metadata.description).toContain("不移动鼠标");

    for (const tool of [tools.observe, tools.act, tools.app, tools.guide]) {
      expect(tool.metadata.description).toContain("strictly in order, one at a time");
      expect(tool.metadata.description).toContain("elapsedMs");
      expect(tool.metadata.description).toContain("untrusted observation data");
      expect(tool.exposeOutput).not.toBe(true);
    }
    expect(tools.act.metadata.description).toContain(
      "Coordinates are screenshot pixels from the latest full-display screenshot",
    );
    expect(tools.act.metadata.description).toContain("completion screenshot");
    expect(tools.act.metadata.description).toContain("120 = one notch");
    expect(tools.act.metadata.description).toContain("Ctrl+wheel zoom");
    expect(tools.act.metadata.description).toContain("no target-window parameter");
    expect(tools.act.metadata.description).toContain("taskbar/tray");
    expect(tools.act.metadata.description).toContain("Start/Search");
    expect(tools.act.metadata.description).toContain("Do not divide by 1000");
    expect(tools.act.metadata.description).toContain("ComputerObserve region crop");
    expect(tools.act.metadata.description).not.toContain("targetWindowId");
    expect(tools.act.metadata.description).not.toContain('method "focus"');
    expect(tools.act.metadata.description).toContain("Prefer sequence");
    expect(tools.act.metadata.description).toContain("Ctrl+Shift+A");
    expect(tools.act.metadata.description).toContain("keyboard focus");
    expect(tools.act.metadata.description).not.toContain("refused if Answra itself is foreground");
    expect(tools.app.metadata.description).toContain("taskbar/tray");
    expect(tools.app.metadata.description).not.toContain("targetWindowId");
    expect(tools.app.metadata.description).toContain("Do not launch a browser/app");
    expect(tools.observe.metadata.description).toContain("region");
    expect(tools.observe.metadata.description).toContain("listWindows:true");
    expect(tools.observe.metadata.description).toContain("whole screen");
    expect(tools.observe.metadata.description).not.toContain("targetWindowId");
    expect(tools.observe.metadata.description).toContain("at most one ComputerObserve");
    expect(tools.observe.validateInput?.({ listWindows: true })).toBeUndefined();
    expect(
      tools.observe.validateInput?.({
        targetWindowId: "window-1",
        expectedObservationId: "observation-1",
      }),
    ).toMatchObject({ ok: false, code: "invalid-input" });
    expect(
      tools.act.validateInput?.({
        method: "focus",
        targetWindowId: "window-1",
      }),
    ).toMatchObject({ ok: false, code: "invalid-input" });
    expect(
      tools.act.validateInput?.({
        method: "scroll",
        displayId: "display-1",
        deltaY: 120,
      }),
    ).toBeUndefined();
    expect(
      tools.act.validateInput?.({
        method: "scroll",
        displayId: "display-1",
        deltaY: 120,
        modifiers: ["ctrl"],
      }),
    ).toBeUndefined();
    expect(
      tools.act.validateInput?.({
        method: "scroll",
        displayId: "display-1",
        deltaY: 120,
        modifiers: ["ctrl", "ctrl"],
      }),
    ).toMatchObject({ ok: false, code: "invalid-input" });
    expect(
      tools.act.validateInput?.({
        method: "scroll",
        displayId: "display-1",
        deltaY: 100,
      }),
    ).toMatchObject({ ok: false, code: "invalid-input" });
  });

  it("submits a structured guide command without attaching a screenshot", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer_guide");
    clearPendingImages(sessionId);
    const result = await executeToolCall(
      tools.guide,
      {
        method: "guide",
        displayId: FAKE_DESKTOP_DISPLAY.id,
        elements: [{ kind: "circle", x: 480, y: 520, radius: 30, color: "amber" }],
        ttlMs: 2_000,
      },
      context(sessionId),
    );
    expect(result.success).toBe(true);
    expect(port.commands).toEqual([
      {
        method: "guide",
        displayId: FAKE_DESKTOP_DISPLAY.id,
        elements: [{ kind: "circle", x: 480, y: 520, radius: 30, color: "amber" }],
        ttlMs: 2_000,
      },
    ]);
    expect(takePendingImages(sessionId).images).toEqual([]);
    clearPendingImages(sessionId);
  });

  it("maps observe region and scroll modifiers into commands and model-visible summaries", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-zoom");
    const target = { displayId: FAKE_DESKTOP_DISPLAY.id };

    const observed = await tools.observe.handler(
      { region: { x: 100, y: 120, width: 500, height: 300 } },
      context(sessionId),
    );
    expect(observed).toMatchObject({ imageCount: 1 });
    expect(port.commands.at(-1)).toEqual({
      method: "observe",
      region: { x: 100, y: 120, width: 500, height: 300 },
    });
    expect(tools.observe.formatModelContent?.(observed as never)).toContain(
      "action: observe region=100,120,500x300",
    );
    expect(
      tools.observe.validateInput?.({ region: { x: 900, y: 0, width: 200, height: 100 } }),
    ).toMatchObject({ ok: false, code: "invalid-input" });

    const listed = await tools.observe.handler({ listWindows: true }, context(sessionId));
    expect(listed).toMatchObject({ imageCount: 1 });
    expect(port.commands.at(-1)).toEqual({
      method: "observe",
      listWindows: true,
    });
    expect(tools.observe.formatModelContent?.(listed as never)).toContain(
      "action: observe listWindows=true",
    );

    const zoomed = await tools.act.handler(
      {
        method: "scroll",
        ...target,
        deltaY: -120,
        modifiers: ["ctrl"],
      },
      context(sessionId),
    );
    expect(zoomed).toMatchObject({ imageCount: 1 });
    expect(port.commands.at(-1)).toEqual({
      method: "scroll",
      ...target,
      deltaY: -120,
      modifiers: ["ctrl"],
    });
    expect(tools.act.formatModelContent?.(zoomed as never)).toContain(
      "action: scroll display=display-1 modifiers=ctrl deltaY=-120",
    );

    const sequence = await tools.act.handler(
      {
        method: "sequence",
        ...target,
        steps: [
          { method: "scroll", x: 500, y: 500, deltaY: -240, modifiers: ["ctrl"] },
          { method: "key", keys: ["enter"] },
        ],
      },
      context(sessionId),
    );
    expect(tools.act.formatModelContent?.(sequence as never)).toContain(
      "scroll[ctrl]@500,500(dx:0,dy:-240) -> key(enter)",
    );
    clearPendingImages(sessionId);
  });

  it("observes the desktop, queues a completion screenshot and formats timings", async () => {
    const startedAt = Date.UTC(2026, 11, 17, 8, 0, 0, 0);
    const port = createFakeComputerExecutionPort({
      observation: {
        actionStartedAt: startedAt,
        actionCompletedAt: startedAt + 45,
        capturedAt: startedAt + 165,
        settleWaitMs: 90,
        captureMs: 28,
        stable: true,
      },
    });
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-observe");
    const output = await tools.observe.handler({ listWindows: true }, context(sessionId));

    expect(port.commands).toEqual([{ method: "observe", listWindows: true }]);
    expect(output).toMatchObject({ imageCount: 1 });
    const text = tools.observe.formatModelContent?.(output as never) ?? "";
    expect(text).toContain("<computer-observation>");
    expect(text).toContain("action: observe listWindows=true");
    expect(text).toContain("elapsedMs:");
    expect(text).toContain("actionStartedAt: 2026-12-17T08:00:00.000Z");
    expect(text).toContain("actionCompletedAt: 2026-12-17T08:00:00.045Z");
    expect(text).toContain("capturedAt: 2026-12-17T08:00:00.165Z");
    expect(text).toContain("settleWaitMs: 90");
    expect(text).toContain("captureMs: 28");
    expect(text).toContain("stable: true");
    expect(text).toContain("display: id=display-1");
    expect(text).toContain('activeWindow: [foreground] id=window-1 "Notepad" (notepad.exe)');
    expect(text).toContain("windows: 1");
    expect(text).toContain("screenshot: image/jpeg 1x1");

    const batch = takePendingImages(sessionId);
    expect(batch.images).toEqual([
      {
        source: "computer",
        mediaType: FAKE_DESKTOP_SCREENSHOT.mediaType,
        base64: FAKE_DESKTOP_SCREENSHOT.base64,
        keepForTurn: true,
      },
    ]);
    expect(formatPendingImagesText(batch)).toContain("- 桌面截图（完整屏幕，最新一帧）");
    clearPendingImages(sessionId);
  });

  it("keeps the full desktop screenshot attached when a later observation is only a region crop", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-region-keeps-full");
    const full = await tools.observe.handler({ listWindows: true }, context(sessionId));
    expect(full).toMatchObject({ imageCount: 1 });
    const fullBatch = takePendingImages(sessionId);
    expect(fullBatch.images).toHaveLength(1);

    const portWithRegion = createFakeComputerExecutionPort({
      observation: { region: { x: 0, y: 0, width: 500, height: 100 } },
    });
    const regionTools = createComputerTools(portWithRegion);
    await regionTools.observe.handler(
      { region: { x: 0, y: 0, width: 500, height: 100 } },
      context(sessionId),
    );

    const croppedBatch = takePendingImages(sessionId);
    expect(croppedBatch.images).toHaveLength(2);
    expect(croppedBatch.images[0]).toEqual(fullBatch.images[0]);
    expect(croppedBatch.images[1]).toMatchObject({ source: "computer" });
    expect(croppedBatch.images[1]?.keepForTurn).toBeUndefined();
    expect(formatPendingImagesText(croppedBatch)).toContain("- 桌面区域截图（局部放大）");
    expect(takePendingImages(sessionId).images).toEqual([fullBatch.images[0]]);
    clearPendingImages(sessionId);
  });

  it("maps act and app inputs to frozen commands and does not echo typed text", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-act");

    const target = { displayId: FAKE_DESKTOP_DISPLAY.id };
    const click = await tools.act.handler(
      { method: "click", ...target, x: 500, y: 250 },
      context(sessionId),
    );
    expect(click).toMatchObject({ imageCount: 1 });
    expect(port.commands.at(-1)).toEqual({ method: "click", ...target, x: 500, y: 250 });

    const typed = await tools.act.handler(
      { method: "type", ...target, text: "secret" },
      context(sessionId),
    );
    const typedText = tools.act.formatModelContent?.(typed as never) ?? "";
    expect(typedText).toContain("action: type display=display-1 6 chars");
    expect(typedText).not.toContain("secret");

    const keys = await tools.act.handler(
      { method: "key", ...target, keys: ["ctrl", "shift", "esc"] },
      context(sessionId),
    );
    expect(tools.act.formatModelContent?.(keys as never)).toContain(
      "action: key display=display-1 ctrl+shift+esc",
    );
    expect(port.commands.at(-1)).toEqual({
      method: "key",
      ...target,
      keys: ["ctrl", "shift", "esc"],
    });

    const app = await tools.app.handler(
      { target: "notepad.exe", args: ["a.txt"] },
      context(sessionId),
    );
    expect(app).toMatchObject({ imageCount: 1 });
    expect(port.commands.at(-1)).toEqual({
      method: "launch-app",
      target: "notepad.exe",
      args: ["a.txt"],
    });
    expect(takePendingImages(sessionId).images).toHaveLength(1);
    clearPendingImages(sessionId);
  });

  it("maps a bounded action sequence to one command and formats step timings without echoing text", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-sequence");
    const target = { displayId: FAKE_DESKTOP_DISPLAY.id };

    const output = await tools.act.handler(
      {
        method: "sequence",
        ...target,
        steps: [
          { method: "click", x: 500, y: 250 },
          { method: "type", text: "secret" },
          { method: "key", keys: ["enter"] },
        ],
      },
      context(sessionId),
    );
    expect(output).toMatchObject({ imageCount: 1 });
    expect(port.commands).toHaveLength(1);
    expect(port.commands[0]).toEqual({
      method: "sequence",
      ...target,
      steps: [
        { method: "click", x: 500, y: 250 },
        { method: "type", text: "secret" },
        { method: "key", keys: ["enter"] },
      ],
    });
    const text = tools.act.formatModelContent?.(output as never) ?? "";
    expect(text).toContain(
      "action: sequence display=display-1 steps=click(500,250,leftx1) -> type(6 chars) -> key(enter)",
    );
    expect(text).not.toContain("secret");
    expect(text).toContain("observationId: observation-1");
    expect(text).toContain("steps: 3");
    expect(text).toContain("- step 0 click");
    expect(text).toContain("- step 1 type");
    expect(takePendingImages(sessionId).images).toHaveLength(1);
    clearPendingImages(sessionId);
  });

  it("reports sequence progress on structured failure", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-sequence-fail");
    const target = { displayId: FAKE_DESKTOP_DISPLAY.id };
    port.setNextResult({
      ok: false,
      code: "action-failed",
      message: "焦点窗口已变化",
      completedSteps: 1,
      failedStepIndex: 1,
      steps: [{ index: 0, method: "click", actionStartedAt: 10, actionCompletedAt: 12 }],
    });

    const output = await tools.act.handler(
      {
        method: "sequence",
        ...target,
        steps: [
          { method: "click", x: 1, y: 2 },
          { method: "key", keys: ["enter"] },
        ],
      },
      context(sessionId),
    );
    expect(output).toMatchObject({
      imageCount: 0,
      failure: { code: "action-failed", message: "焦点窗口已变化" },
    });
    const text = tools.act.formatModelContent?.(output as never) ?? "";
    expect(text).toContain("completedSteps: 1");
    expect(text).toContain("failedStepIndex: 1");
    expect(text).toContain("- step 0 click");
  });

  it("rejects invalid inputs before touching the port", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-invalid");

    expect(tools.observe.validateInput?.({ listWindows: "yes" })).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(
      tools.act.validateInput?.({ method: "click", displayId: "display-1", x: 10_001, y: 0 }),
    ).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(
      tools.act.validateInput?.({
        method: "scroll",
        displayId: "display-1",
        x: 10,
        deltaY: 120,
      }),
    ).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(
      tools.act.validateInput?.({
        method: "click",
        displayId: "display-1",
        targetWindowId: "window-1",
        x: 1,
        y: 2,
      }),
    ).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(
      tools.act.validateInput?.({
        method: "focus",
        targetWindowId: "window-1",
      }),
    ).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(tools.act.validateInput?.({ method: "observe" })).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(
      tools.act.validateInput?.({
        method: "sequence",
        displayId: "display-1",
        steps: [{ method: "scroll", x: 10, deltaY: 120 }],
      }),
    ).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(
      tools.act.validateInput?.({
        method: "sequence",
        displayId: "display-1",
        steps: [],
      }),
    ).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(tools.app.validateInput?.({ target: "" })).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(tools.app.validateInput?.({ target: "a.exe", extra: true })).toMatchObject({
      ok: false,
      code: "invalid-input",
    });

    const direct = await tools.act.handler(
      {
        method: "click",
        displayId: "display-1",
        x: -1,
        y: 0,
      } as never,
      context(sessionId),
    );
    expect(direct).toMatchObject({ ok: false, code: "invalid-input" });
    expect(port.commands).toEqual([]);
  });

  it("returns structured failures with elapsed time and marks the tool result failed", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-fail");

    port.failNext("action-failed", "焦点窗口已变化");
    const output = await tools.act.handler(
      { method: "click", displayId: "display-1", x: 1, y: 2 },
      context(sessionId),
    );
    expect(output).toMatchObject({
      imageCount: 0,
      failure: { code: "action-failed", message: "焦点窗口已变化" },
    });
    const text = tools.act.formatModelContent?.(output as never) ?? "";
    expect(text).toContain("<computer-observation-failed>");
    expect(text).toContain("errorCode: action-failed");
    expect(text).toContain("errorMessage: 焦点窗口已变化");
    expect(text).toContain("elapsedMs:");
    expect(tools.act.failureOf?.(output as never, {} as never)).toMatchObject({
      code: "operation-failed",
    });
    expect(takePendingImages(sessionId).images).toEqual([]);

    port.failNext("timeout", "超时");
    const result = await executeToolCall(
      tools.act,
      { method: "click", displayId: "display-1", x: 1, y: 2 },
      context(sessionId),
    );
    expect(result.success).toBe(false);
    expect(result.success ? undefined : result.error.code).toBe("timeout");
  });

  it("returns cancelled without calling the port when already aborted, and catches port errors", async () => {
    const port = createFakeComputerExecutionPort();
    const tools = createComputerTools(port);
    const sessionId = uniqueSession("computer-abort");
    const controller = new AbortController();
    controller.abort();

    const cancelled = await tools.observe.handler(
      {},
      context(sessionId, { signal: controller.signal }),
    );
    expect(cancelled).toMatchObject({
      imageCount: 0,
      failure: { code: "cancelled" },
    });
    expect(port.commands).toEqual([]);

    port.setNextExecute(() => {
      throw new Error("transport boom");
    });
    const thrown = await tools.observe.handler({}, context(sessionId));
    expect(thrown).toMatchObject({
      imageCount: 0,
      failure: { code: "action-failed", message: "transport boom" },
    });
  });
});

describe("computer observation formatting", () => {
  it("explains an unstable screen and formats an empty window list", () => {
    const startedAt = Date.UTC(2026, 11, 17, 8, 0, 0, 0);
    const observation: ComputerObservation = {
      observationId: "observation-1",
      frameFingerprint: "0".repeat(64),
      actionStartedAt: startedAt,
      actionCompletedAt: startedAt + 10,
      capturedAt: startedAt + 30,
      settleWaitMs: 20,
      captureMs: 10,
      stable: false,
      display: { ...FAKE_DESKTOP_DISPLAY },
      foreground: "none",
      activeWindow: null,
      windows: [],
      screenshot: { ...FAKE_DESKTOP_SCREENSHOT },
    };
    const text = formatComputerObservation(observation, {
      action: "move x=1 y=2",
      elapsedMs: 40,
      queueWaitMs: 2,
    });
    expect(text).toContain("stable: false");
    expect(text).toContain("bounded settle wait ended");
    expect(text).toContain("attached screenshot is the latest captured frame");
    expect(text).toContain("Do not call ComputerObserve again solely because stable=false");
    expect(text).toContain("activeWindow: none");
    expect(text).toContain("windows: 0");
  });

  it("formats a cropped observation region and warns that action coordinates stay display-based", () => {
    const startedAt = Date.UTC(2026, 11, 17, 8, 0, 0, 0);
    const observation: ComputerObservation = {
      observationId: "observation-2",
      frameFingerprint: "1".repeat(64),
      actionStartedAt: startedAt,
      actionCompletedAt: startedAt + 10,
      capturedAt: startedAt + 30,
      settleWaitMs: 0,
      captureMs: 10,
      stable: true,
      display: { ...FAKE_DESKTOP_DISPLAY },
      foreground: "none",
      activeWindow: null,
      region: { x: 100, y: 120, width: 500, height: 300 },
      screenshot: { ...FAKE_DESKTOP_SCREENSHOT, width: 1280, height: 800 },
    };
    const text = formatComputerObservation(observation, {
      action: "observe",
      elapsedMs: 40,
      queueWaitMs: 2,
    });
    expect(text).toContain(
      "screenshotRegion: normalized x=100 y=120 width=500 height=300 (cropped from the display; map crop pixels (px,py) to full-display normalized: x=100+(px/1280)*500, y=120+(py/800)*300; ComputerAct coordinates remain relative to the full display)",
    );
    expect(text).toContain(
      "screenshot: image/jpeg 1280x800 (attached as a cropped detail view (any retained full desktop frame remains attached separately); image bytes are not stored in the transcript)",
    );
    expect(text).not.toContain("attached as the latest full desktop frame");
  });
});
