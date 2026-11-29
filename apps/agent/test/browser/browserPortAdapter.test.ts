import { type BrowserExecuteResult, parseBrowserTabId } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { createBrowserPortBridge } from "../../src/browser";
import type { AgentFrame } from "../../src/worker/protocol";

function snapshot(tabId = parseBrowserTabId("tab_1")) {
  return {
    tabId,
    url: "https://example.com/",
    title: "示例",
    text: "正文",
    elements: [{ ref: "e1", tag: "button", label: "提交" }],
    truncated: false,
    generation: 1,
  } as const;
}

function setup() {
  const frames: AgentFrame[] = [];
  const bridge = createBrowserPortBridge({ send: (frame) => frames.push(frame) });
  return { bridge, frames };
}

describe("browser port adapter", () => {
  it("correlates the result by id and returns the snapshot", async () => {
    const { bridge, frames } = setup();
    const tabId = parseBrowserTabId("tab_1");
    const pending = bridge.port.snapshot(tabId);
    const request = frames[0];
    if (request?.type !== "browser-execute") throw new Error("missing browser-execute frame");

    bridge.resolve({
      id: "unrelated-id",
      type: "browser-execute-result",
      result: { ok: false, code: "tab-missing", message: "stale" } as BrowserExecuteResult,
    });
    bridge.resolve({
      id: request.id,
      type: "browser-execute-result",
      result: { ok: true, kind: "snapshot", snapshot: snapshot(tabId) },
    });

    await expect(pending).resolves.toMatchObject({ tabId, title: "示例" });
    expect(request.command).toEqual({ method: "snapshot", tabId });
  });

  it("turns a failure result into an error and rejects pending work on close", async () => {
    const { bridge, frames } = setup();
    const tabId = parseBrowserTabId("tab_1");
    const first = bridge.port.click(tabId, "e1");
    const request = frames[0];
    if (request?.type !== "browser-execute") throw new Error("missing browser-execute frame");
    bridge.resolve({
      id: request.id,
      type: "browser-execute-result",
      result: { ok: false, code: "action-failed", message: "label-mismatch" },
    });
    await expect(first).rejects.toThrow("browser-action-failed: label-mismatch");

    const second = bridge.port.fill(tabId, "e1", "x");
    bridge.close();
    await expect(second).rejects.toThrow("browser-execute-closed");
  });
});
