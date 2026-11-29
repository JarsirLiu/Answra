import { describe, expect, it } from "vitest";
import {
  BROWSER_SEARCH_BASE_URL,
  isBrowserSearchUrl,
  normalizeBrowserUrl,
  parseBrowserUrl,
  resolveBrowserAddress,
} from "../src/channels/browser";
import {
  BROWSER_EVAL_SCRIPT_MAX_CHARS,
  BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT,
  BROWSER_SNAPSHOT_TEXT_MAX_CHARS,
  type BrowserPageSnapshot,
  browserExecuteCommandSchema,
  browserExecuteResultSchema,
  browserPageSnapshotSchema,
  browserTabIdSchema,
  isBrowserTabId,
  parseBrowserTabId,
} from "../src/schema";

function createSnapshot(overrides: Partial<Record<keyof BrowserPageSnapshot, unknown>> = {}) {
  return {
    tabId: "tab_1",
    url: "https://example.com/",
    title: "示例",
    text: "可见正文",
    elements: [{ ref: "e1", tag: "button", role: "button", label: "提交" }],
    truncated: false,
    generation: 1,
    ...overrides,
  };
}

describe("browser tab id schema", () => {
  it("narrows valid ids and rejects bare strings", () => {
    expect(parseBrowserTabId("tab_1")).toBe("tab_1");
    expect(isBrowserTabId("tab_abc-123")).toBe(true);
    expect(isBrowserTabId("tab_")).toBe(false);
    expect(isBrowserTabId("tab_1;drop")).toBe(false);
    expect(isBrowserTabId("tab-1")).toBe(false);
    expect(isBrowserTabId(42)).toBe(false);
    expect(() => browserTabIdSchema.parse("tab_")).toThrow();
  });
});

describe("browser page snapshot schema", () => {
  it("round-trips a snapshot through JSON", () => {
    const snapshot = createSnapshot();

    expect(browserPageSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  it("rejects a snapshot whose tab id was not assigned by the desktop host", () => {
    expect(browserPageSnapshotSchema.safeParse(createSnapshot({ tabId: "page-1" })).success).toBe(
      false,
    );
  });

  it("rejects text above the shared budget instead of silently accepting it", () => {
    const overBudget = "字".repeat(BROWSER_SNAPSHOT_TEXT_MAX_CHARS + 1);

    expect(browserPageSnapshotSchema.safeParse(createSnapshot({ text: overBudget })).success).toBe(
      false,
    );
    expect(
      browserPageSnapshotSchema.safeParse(
        createSnapshot({ text: "字".repeat(BROWSER_SNAPSHOT_TEXT_MAX_CHARS) }),
      ).success,
    ).toBe(true);
  });

  it("rejects more element refs than the shared budget", () => {
    const elements = Array.from({ length: BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT + 1 }, (_, index) => ({
      ref: `e${index + 1}`,
      tag: "button",
    }));

    expect(browserPageSnapshotSchema.safeParse(createSnapshot({ elements })).success).toBe(false);
  });

  it("rejects page fields outside the read-only contract", () => {
    expect(
      browserPageSnapshotSchema.safeParse({ ...createSnapshot(), html: "<div/>" }).success,
    ).toBe(false);
  });

  it("rejects a negative or fractional generation", () => {
    expect(browserPageSnapshotSchema.safeParse(createSnapshot({ generation: -1 })).success).toBe(
      false,
    );
    expect(browserPageSnapshotSchema.safeParse(createSnapshot({ generation: 1.5 })).success).toBe(
      false,
    );
  });
});

describe("browser execute command and result schemas", () => {
  it("accepts only the frozen command set and rejects arbitrary CDP methods", () => {
    const tabId = parseBrowserTabId("tab_1");
    expect(browserExecuteCommandSchema.safeParse({ method: "snapshot", tabId }).success).toBe(true);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "click", tabId, ref: "e3", label: "提交" })
        .success,
    ).toBe(true);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "fill", tabId, ref: "e1", value: "你好" })
        .success,
    ).toBe(true);
    expect(
      browserExecuteCommandSchema.safeParse({
        method: "navigate",
        tabId,
        url: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "click", tabId, ref: "document.body" })
        .success,
    ).toBe(false);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "evaluate", tabId, expression: "1+1" })
        .success,
    ).toBe(false);
  });

  it("accepts evaluate and screenshot commands with bounded inputs", () => {
    const tabId = parseBrowserTabId("tab_1");
    expect(
      browserExecuteCommandSchema.safeParse({ method: "evaluate", tabId, script: "document.title" })
        .success,
    ).toBe(true);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "evaluate", tabId, script: "" }).success,
    ).toBe(false);
    expect(
      browserExecuteCommandSchema.safeParse({
        method: "evaluate",
        tabId,
        script: "x".repeat(BROWSER_EVAL_SCRIPT_MAX_CHARS + 1),
      }).success,
    ).toBe(false);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "screenshot", tabId, fullPage: true })
        .success,
    ).toBe(true);
    expect(
      browserExecuteCommandSchema.safeParse({ method: "screenshot", tabId, clip: {} }).success,
    ).toBe(false);
  });

  it("round-trips evaluation and screenshot results", () => {
    const evaluation = { ok: true, kind: "evaluation", value: { title: "x" } } as const;
    expect(browserExecuteResultSchema.parse(JSON.parse(JSON.stringify(evaluation)))).toEqual(
      evaluation,
    );
    const screenshot = {
      ok: true,
      kind: "screenshot",
      image: { mediaType: "image/jpeg", base64: "abc", width: 800, height: 600 },
    } as const;
    expect(browserExecuteResultSchema.parse(screenshot)).toEqual(screenshot);
    expect(
      browserExecuteResultSchema.safeParse({
        ok: true,
        kind: "screenshot",
        image: { mediaType: "image/gif", base64: "abc", width: 1, height: 1 },
      }).success,
    ).toBe(false);
  });

  it("round-trips success results and rejects unknown error codes", () => {
    const success = {
      ok: true,
      kind: "snapshot",
      snapshot: createSnapshot(),
    } as const;
    expect(browserExecuteResultSchema.parse(JSON.parse(JSON.stringify(success)))).toEqual(success);
    expect(
      browserExecuteResultSchema.safeParse({ ok: false, code: "unauthorized", message: "x" })
        .success,
    ).toBe(false);
  });
});

describe("browser address normalization", () => {
  it("completes bare public domains as https and local addresses as http", () => {
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com");
    expect(normalizeBrowserUrl(" zh.wikipedia.org/wiki/首页 ")).toBe(
      "https://zh.wikipedia.org/wiki/首页",
    );
    expect(normalizeBrowserUrl("localhost:3000/path")).toBe("http://localhost:3000/path");
    expect(normalizeBrowserUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeBrowserUrl("192.168.1.10:9000")).toBe("http://192.168.1.10:9000");
  });

  it("keeps already qualified http(s) addresses unchanged", () => {
    expect(parseBrowserUrl("https://example.com/a?q=1#f")).toBe("https://example.com/a?q=1#f");
    expect(parseBrowserUrl("http://localhost:5173")).toBe("http://localhost:5173");
  });

  it("rejects non-network protocols, credentials, search words and blank input", () => {
    expect(normalizeBrowserUrl("javascript:alert(1)")).toBeUndefined();
    expect(normalizeBrowserUrl("data:text/html,x")).toBeUndefined();
    expect(normalizeBrowserUrl("file:///C:/x")).toBeUndefined();
    expect(normalizeBrowserUrl("ftp://example.com")).toBeUndefined();
    expect(normalizeBrowserUrl("user:pass@example.com")).toBeUndefined();
    expect(normalizeBrowserUrl("今天天气怎么样")).toBeUndefined();
    expect(normalizeBrowserUrl("   ")).toBeUndefined();
  });

  it("routes non-URL address-bar input to the fixed Bing search endpoint", () => {
    expect(resolveBrowserAddress("今天天气怎么样")).toBe(
      `${BROWSER_SEARCH_BASE_URL}${encodeURIComponent("今天天气怎么样")}`,
    );
    expect(resolveBrowserAddress("web components")).toBe(
      `${BROWSER_SEARCH_BASE_URL}web%20components`,
    );
    expect(resolveBrowserAddress("example.com")).toBe("https://example.com");
    expect(resolveBrowserAddress("localhost:5173")).toBe("http://localhost:5173");
    expect(isBrowserSearchUrl(resolveBrowserAddress("今天天气怎么样") ?? "")).toBe(true);
    expect(isBrowserSearchUrl("https://example.com/")).toBe(false);
  });

  it("never turns an explicit non-network protocol into a search query", () => {
    expect(resolveBrowserAddress("javascript:alert(1)")).toBeUndefined();
    expect(resolveBrowserAddress("data:text/html,x")).toBeUndefined();
    expect(resolveBrowserAddress("user:pass@example.com")).toBeUndefined();
    expect(resolveBrowserAddress("   ")).toBeUndefined();
  });
});
