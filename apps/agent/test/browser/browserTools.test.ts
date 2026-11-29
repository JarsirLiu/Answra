import type { BrowserPageSnapshot } from "@answra/shared";
import { describe, expect, it } from "vitest";
import {
  createBrowserTools,
  createFakeBrowserExecutionPort,
  type FakeBrowserExecutionPort,
} from "../../src/browser";

function context() {
  return {
    toolCallId: "call_1",
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run_1",
    sessionId: "session_1",
  };
}

async function setup() {
  const port: FakeBrowserExecutionPort = createFakeBrowserExecutionPort();
  const tabId = await port.openTab("https://example.com/");
  port.setProbe(tabId, {
    title: "示例页面",
    text: "可见正文",
    elements: [
      { tag: "input", label: "搜索" },
      { tag: "button", label: "提交" },
    ],
  });
  const tools = createBrowserTools(port);
  return { port, tools, byName: new Map(tools.map((tool) => [tool.metadata.name, tool])) };
}

function snapshotOf(result: unknown): BrowserPageSnapshot {
  return (result as { snapshot: BrowserPageSnapshot }).snapshot;
}

describe("browser domain tools", () => {
  it("registers exactly four tools with stable names and budgets", async () => {
    const { tools } = await setup();
    expect(tools.map((tool) => tool.metadata.name)).toEqual([
      "BrowserSnapshot",
      "BrowserNavigate",
      "BrowserClick",
      "BrowserFill",
    ]);
    for (const tool of tools) {
      expect(tool.metadata.timeoutMs).toBe(30_000);
      expect(tool.metadata.concurrentSafe).toBe(false);
    }
  });

  it("formats a snapshot with refs as the model observation", async () => {
    const { byName } = await setup();
    const tool = byName.get("BrowserSnapshot");
    if (!tool) throw new Error("missing snapshot tool");
    const result = await tool.handler({}, context());

    const text = tool.formatModelContent?.(result) ?? "";
    expect(text).toContain("title: 示例页面");
    expect(text).toContain("e1 [input] 搜索");
    expect(text).toContain("e2 [button] 提交");
  });

  it("rejects search words and non-http(s) addresses in navigate", async () => {
    const { byName } = await setup();
    const tool = byName.get("BrowserNavigate");
    if (!tool) throw new Error("missing navigate tool");
    expect(await tool.handler({ url: "今天天气怎么样" }, context())).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(await tool.handler({ url: "javascript:alert(1)" }, context())).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
  });

  it("validates refs and forwards click/fill to the port", async () => {
    const { byName, port } = await setup();
    const click = byName.get("BrowserClick");
    const fill = byName.get("BrowserFill");
    if (!click || !fill) throw new Error("missing action tools");

    expect(await click.handler({ ref: "document.body" }, context())).toMatchObject({
      ok: false,
      code: "invalid-input",
    });
    expect(await fill.handler({ ref: "e1", value: "x".repeat(5_000) }, context())).toMatchObject({
      ok: false,
      code: "invalid-input",
    });

    await click.handler({ ref: "e2", label: "提交" }, context());
    const filled = await fill.handler({ ref: "e1", value: "Answra", label: "搜索" }, context());

    expect(port.actions).toEqual([
      { kind: "click", ref: "e2" },
      { kind: "fill", ref: "e1", value: "Answra" },
    ]);
    expect(snapshotOf(filled).generation).toBeGreaterThan(0);
    expect(fill.formatModelContent?.(filled)).toContain("已填写 e1");
  });
});
