import type { ComputerGuideBridge, ComputerGuideState } from "@answra/shared";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerGuideOverlayApp } from "../src/computer/ComputerGuideOverlayApp";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createBridge() {
  let listener: ((scene: ComputerGuideState | null) => void) | undefined;
  const bridge = {
    onSceneChanged: (next: (scene: ComputerGuideState | null) => void) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  } satisfies ComputerGuideBridge;
  return {
    bridge,
    push(scene: ComputerGuideState | null) {
      listener?.(scene);
    },
  };
}

describe("ComputerGuideOverlayApp", () => {
  it("renders normalized guide primitives and clears the canvas when main clears the scene", () => {
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const canvasContext = {
      clearRect: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      stroke: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 64 })),
      save: vi.fn(),
      restore: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      canvasContext as unknown as CanvasRenderingContext2D,
    );
    const harness = createBridge();
    const { container, unmount } = render(<ComputerGuideOverlayApp bridge={harness.bridge} />);

    act(() =>
      harness.push({
        displayId: "display-1",
        ttlMs: 2_000,
        elements: [
          { kind: "circle", x: 500, y: 250, radius: 100 },
          { kind: "rect", x: 100, y: 200, width: 300, height: 100 },
          { kind: "arrow", from: { x: 100, y: 100 }, to: { x: 500, y: 500 } },
          {
            kind: "path",
            points: [
              { x: 0, y: 0 },
              { x: 1000, y: 1000 },
            ],
          },
          { kind: "label", x: 500, y: 500, text: "目标区域" },
        ],
      }),
    );

    expect(container.querySelector("canvas")).toBeInTheDocument();
    expect(canvasContext.arc).toHaveBeenCalledWith(640, 180, 72, 0, Math.PI * 2);
    expect(canvasContext.fillText).toHaveBeenCalledWith(
      "目标区域",
      expect.any(Number),
      expect.any(Number),
    );
    expect(canvasContext.quadraticCurveTo).toHaveBeenCalled();
    expect(canvasContext.stroke).toHaveBeenCalled();

    act(() => harness.push(null));
    expect(canvasContext.clearRect).toHaveBeenLastCalledWith(0, 0, 1280, 720);

    unmount();
  });
});
