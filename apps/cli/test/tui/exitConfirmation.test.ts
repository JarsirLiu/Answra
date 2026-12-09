import { afterEach, describe, expect, it, vi } from "vitest";
import { createExitConfirmation } from "../../src/tui/exitConfirmation";

describe("createExitConfirmation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exits immediately when nothing is running", () => {
    const warn = vi.fn();
    const confirmation = createExitConfirmation(5000);

    expect(confirmation.request(0, warn)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once and lets the next request through", () => {
    const warn = vi.fn();
    const confirmation = createExitConfirmation(5000);

    expect(confirmation.request(2, warn)).toBe(false);
    expect(warn).toHaveBeenCalledWith(2);
    expect(confirmation.request(2, warn)).toBe(true);
  });

  it("disarms after the confirmation window expires", () => {
    vi.useFakeTimers();
    const warn = vi.fn();
    const confirmation = createExitConfirmation(5000);

    expect(confirmation.request(1, warn)).toBe(false);
    vi.advanceTimersByTime(5000);

    expect(confirmation.request(1, warn)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("can be disarmed explicitly", () => {
    const warn = vi.fn();
    const confirmation = createExitConfirmation(5000);

    confirmation.request(1, warn);
    confirmation.disarm();

    expect(confirmation.request(1, warn)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
