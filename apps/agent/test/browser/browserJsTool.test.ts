import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runBrowserJs } from "../../src/browser/sandbox/browserJsRunner";
import {
  createFakeBrowserExecutionPort,
  FAKE_SCREENSHOT,
  type FakeBrowserExecutionPort,
} from "../../src/browser/testing/fakeBrowserExecutionPort";
import { createBrowserJsTool } from "../../src/browser/tools/createBrowserJsTool";
import {
  clearPendingImages,
  enqueuePendingImages,
  takePendingImages,
} from "../../src/core/attachment/pendingImages";
import type { ToolContext } from "../../src/core/tool/contracts";

async function writeWorker(source: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "answra-browser-js-"));
  const file = path.join(directory, "worker.mjs");
  await fs.writeFile(file, source, "utf8");
  return file;
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    toolCallId: "call_1",
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run_1",
    sessionId: `session_${Math.random().toString(36).slice(2)}`,
    ...overrides,
  };
}

async function setup() {
  const port: FakeBrowserExecutionPort = createFakeBrowserExecutionPort();
  const tabId = await port.openTab("https://example.com/");
  return { port, tabId };
}

const SIMPLE_WORKER = `
import { parentPort, workerData } from "node:worker_threads";
parentPort.postMessage({ kind: "done", ok: true, value: "ran:" + workerData.code });
`;

const SCREENSHOT_WORKER = `
import { parentPort } from "node:worker_threads";
parentPort.on("message", (message) => {
  if (message.kind === "call-result") {
    parentPort.postMessage({ kind: "done", ok: true, value: "screenshot done" });
  }
});
parentPort.postMessage({ kind: "call", id: 1, method: "screenshot", args: ["tab_fake-1"] });
`;

describe("browser JS tool", () => {
  it("rejects empty code and a missing worker path before running anything", async () => {
    const { port } = await setup();
    const tool = createBrowserJsTool(port);
    expect(await tool.handler({ code: "" }, context())).toMatchObject({ ok: false });
    expect(await tool.handler({ code: "return 1" }, context())).toMatchObject({
      ok: false,
      code: "handler-failed",
    });
    expect(port.actions).toEqual([]);
  });

  it("runs the snippet and formats its return value", async () => {
    const { port } = await setup();
    const workerPath = await writeWorker(SIMPLE_WORKER);
    const tool = createBrowserJsTool(port);
    const output = await tool.handler(
      { code: "return 42" },
      context({ workerPaths: { browser: workerPath } }),
    );
    expect(tool.formatModelContent?.(output as never)).toContain("ran:return 42");
  });

  it("registers exactly one tool named BrowserUse", async () => {
    const { port } = await setup();
    const tool = createBrowserJsTool(port);
    expect(tool.metadata.name).toBe("BrowserUse");
    expect(tool.inputSchema.required).toEqual(["code"]);
    // 三套能力的分工必须由描述说清：内置浏览器、信息搜索、用户真实浏览器。
    expect(tool.metadata.description).toContain("built-in browser");
    expect(tool.metadata.description).toContain("does not share the user's own login state");
    expect(tool.metadata.description).toContain("WebSearch");
    expect(tool.metadata.description).toContain("browser-skill");
  });
});

describe("browser JS runner", () => {
  it("collects screenshots produced during the run without touching the port result", async () => {
    const { port } = await setup();
    const workerPath = await writeWorker(SCREENSHOT_WORKER);
    const result = await runBrowserJs({
      port,
      workerPath,
      code: "return 1",
      signal: new AbortController().signal,
    });
    expect(result.text).toBe("screenshot done");
    expect(result.images).toEqual([FAKE_SCREENSHOT]);
  });
});

describe("browser screenshots queue", () => {
  it("keeps at most four images, reports the overflow and clears on read", () => {
    const sessionId = "session_queue";
    const screenshot = {
      source: "browser" as const,
      mediaType: FAKE_SCREENSHOT.mediaType,
      base64: FAKE_SCREENSHOT.base64,
    };
    enqueuePendingImages(sessionId, [screenshot, screenshot, screenshot, screenshot, screenshot]);
    const batch = takePendingImages(sessionId);
    expect(batch.images).toHaveLength(4);
    expect(batch.dropped).toBe(1);
    expect(takePendingImages(sessionId)).toEqual({ images: [], dropped: 0 });
    enqueuePendingImages(sessionId, [screenshot]);
    clearPendingImages(sessionId);
    expect(takePendingImages(sessionId)).toEqual({ images: [], dropped: 0 });
  });
});
