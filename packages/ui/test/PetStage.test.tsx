import { PET_STATES } from "@answra/shared";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PET_FRAMES } from "../src/pet/frames";
import { PetStage } from "../src/pet/PetStage";

/** 当前可见的帧序号；只有一张帧带 data-active。 */
function activeIndex(container: HTMLElement): number {
  const frames = Array.from(container.querySelectorAll<HTMLImageElement>(".pet-frame"));
  return frames.findIndex((frame) => frame.dataset.active === "true");
}

describe("PetStage", () => {
  afterEach(() => vi.useRealTimers());

  it("ships a frame set with matching durations for every state", () => {
    for (const state of PET_STATES) {
      const { durations, frames } = PET_FRAMES[state];
      expect(frames.length).toBeGreaterThan(0);
      expect(durations).toHaveLength(frames.length);
      expect(durations.every((duration) => duration > 0)).toBe(true);
    }
  });

  it("holds the first frame, then advances and wraps by each frame's own duration", () => {
    vi.useFakeTimers();
    const { container } = render(<PetStage state="idle" />);
    const first = PET_FRAMES.idle.durations[0] ?? 0;
    const second = PET_FRAMES.idle.durations[1] ?? 0;

    expect(activeIndex(container)).toBe(0);

    act(() => vi.advanceTimersByTime(first - 1));
    expect(activeIndex(container)).toBe(0);

    act(() => vi.advanceTimersByTime(1));
    expect(activeIndex(container)).toBe(1);

    act(() => vi.advanceTimersByTime(second));
    expect(activeIndex(container)).toBe(0);
  });

  it("stays on the first frame when the user asks for reduced motion", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    const { container } = render(<PetStage state="working" />);
    act(() => vi.advanceTimersByTime(5000));

    expect(activeIndex(container)).toBe(0);
    vi.unstubAllGlobals();
  });
});
