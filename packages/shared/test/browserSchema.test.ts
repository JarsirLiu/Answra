import { describe, expect, it } from "vitest";
import {
  BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT,
  BROWSER_SNAPSHOT_TEXT_MAX_CHARS,
  type BrowserPageSnapshot,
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
