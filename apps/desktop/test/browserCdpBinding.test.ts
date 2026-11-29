import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import { createBrowserCdpBinding } from "../src/main/browser/cdp/browserCdpBinding";

interface FakeDebugger {
  isAttached: () => boolean;
  attach: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
  sendCommand: ReturnType<typeof vi.fn>;
}

function createContents(options: { destroyed?: boolean; attached?: boolean } = {}) {
  const state = {
    destroyed: options.destroyed ?? false,
    attached: options.attached ?? false,
  };
  const debuggerApi: FakeDebugger = {
    isAttached: () => state.attached,
    attach: vi.fn(() => {
      state.attached = true;
    }),
    detach: vi.fn(() => {
      state.attached = false;
    }),
    sendCommand: vi.fn(async () => ({ result: { value: { title: "t" } } })),
  };
  const contents = {
    isDestroyed: () => state.destroyed,
    debugger: debuggerApi,
  };
  return { contents: contents as unknown as WebContents, state, debuggerApi };
}

describe("browser CDP binding", () => {
  it("attaches lazily once and returns the remote value", async () => {
    const { contents, debuggerApi } = createContents();
    const binding = createBrowserCdpBinding(contents);

    expect(binding.isAttached()).toBe(false);
    const value = await binding.evaluate("2 + 2");

    expect(value).toEqual({ title: "t" });
    expect(debuggerApi.attach).toHaveBeenCalledOnce();
    expect(debuggerApi.attach).toHaveBeenCalledWith("1.3");
    expect(debuggerApi.sendCommand).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ returnByValue: true }),
    );

    await binding.evaluate("2 + 2");
    expect(debuggerApi.attach).toHaveBeenCalledOnce();
  });

  it("detaches before navigation and can attach again afterwards", async () => {
    const { contents, debuggerApi, state } = createContents({ attached: true });
    const binding = createBrowserCdpBinding(contents);

    binding.detach();
    expect(debuggerApi.detach).toHaveBeenCalledOnce();
    expect(state.attached).toBe(false);

    await binding.ensureAttached();
    expect(state.attached).toBe(true);
  });

  it("fails closed once the page is destroyed", async () => {
    const { contents, debuggerApi } = createContents({ destroyed: true });
    const binding = createBrowserCdpBinding(contents);

    await expect(binding.evaluate("1")).rejects.toThrow("browser-cdp-closed");
    expect(debuggerApi.attach).not.toHaveBeenCalled();
  });

  it("disposes the binding when the page disappears mid-command", async () => {
    const { contents, debuggerApi, state } = createContents({ attached: true });
    debuggerApi.sendCommand.mockRejectedValueOnce(new Error("Object has been destroyed"));
    const binding = createBrowserCdpBinding(contents);

    await expect(binding.evaluate("1")).rejects.toThrow("browser-cdp-evaluate-failed");

    state.destroyed = true;
    await expect(binding.evaluate("1")).rejects.toThrow("browser-cdp-closed");
  });

  it("reports attach failures without retrying", async () => {
    const { contents, debuggerApi } = createContents();
    debuggerApi.attach.mockImplementationOnce(() => {
      throw new Error("Another debugger is already attached");
    });
    const binding = createBrowserCdpBinding(contents);

    await expect(binding.evaluate("1")).rejects.toThrow("browser-cdp-attach-failed");
    expect(debuggerApi.attach).toHaveBeenCalledOnce();
  });
});
