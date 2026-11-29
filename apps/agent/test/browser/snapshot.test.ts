import {
  BROWSER_ELEMENT_LABEL_MAX_CHARS,
  BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT,
  BROWSER_SNAPSHOT_TEXT_MAX_CHARS,
  BROWSER_SNAPSHOT_TITLE_MAX_CHARS,
  type BrowserPageSnapshot,
  parseBrowserTabId,
} from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import { buildBrowserPageSnapshot, isNewerBrowserSnapshot } from "../../src/browser";

const tabId = parseBrowserTabId("tab_1");

const probe = {
  title: "示例页面",
  text: "第一段\n第二段",
  elements: [
    { tag: "a", role: "link", label: "文档" },
    { tag: "button", label: "提交" },
  ],
};

function build(overrides: { probe?: unknown; url?: string; generation?: number } = {}) {
  return buildBrowserPageSnapshot({
    tabId,
    generation: overrides.generation ?? 1,
    url: overrides.url ?? "https://example.com/docs",
    probe: "probe" in overrides ? overrides.probe : probe,
  });
}

function snapshotOf(overrides: { probe?: unknown } = {}): BrowserPageSnapshot {
  const result = build(overrides);
  if (!result.ok) throw new Error(`expected a snapshot, got ${result.reason}`);
  return result.snapshot;
}

describe("browser page snapshot builder", () => {
  it("assigns stable refs and keeps the host-provided url", () => {
    const snapshot = snapshotOf();

    expect(snapshot).toMatchObject({
      url: "https://example.com/docs",
      title: "示例页面",
      text: "第一段\n第二段",
      truncated: false,
      generation: 1,
    });
    expect(snapshot.elements).toEqual([
      { ref: "e1", tag: "a", role: "link", label: "文档" },
      { ref: "e2", tag: "button", label: "提交" },
    ]);
  });

  it("fails closed on probes outside the read-only contract", () => {
    for (const invalid of [
      null,
      "text",
      { title: "t", text: "x" },
      { title: "t", text: "x", elements: [{ tag: "" }] },
      { title: "t", text: "x", elements: [], html: "<div/>" },
    ]) {
      expect(build({ probe: invalid })).toEqual({ ok: false, reason: "invalid-probe" });
    }
  });

  it("truncates text at the shared budget", () => {
    const snapshot = snapshotOf({
      probe: { title: "t", text: "a".repeat(BROWSER_SNAPSHOT_TEXT_MAX_CHARS + 10), elements: [] },
    });

    expect(snapshot.text).toHaveLength(BROWSER_SNAPSHOT_TEXT_MAX_CHARS);
    expect(snapshot.truncated).toBe(true);
  });

  it("truncates titles so a hostile page cannot bypass the schema", () => {
    const snapshot = snapshotOf({
      probe: { title: "标".repeat(BROWSER_SNAPSHOT_TITLE_MAX_CHARS + 1), text: "", elements: [] },
    });

    expect(snapshot.title).toHaveLength(BROWSER_SNAPSHOT_TITLE_MAX_CHARS);
    expect(snapshot.truncated).toBe(true);
  });

  it("caps element refs at the shared budget", () => {
    const elements = Array.from({ length: BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT + 5 }, () => ({
      tag: "button",
    }));

    const snapshot = snapshotOf({ probe: { title: "t", text: "", elements } });

    expect(snapshot.elements).toHaveLength(BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT);
    expect(snapshot.elements.at(-1)?.ref).toBe(`e${BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT}`);
    expect(snapshot.truncated).toBe(true);
  });

  it("truncates element labels and reports it", () => {
    const snapshot = snapshotOf({
      probe: {
        title: "t",
        text: "",
        elements: [{ tag: "button", label: "标".repeat(BROWSER_ELEMENT_LABEL_MAX_CHARS + 1) }],
      },
    });

    expect(snapshot.elements[0]?.label).toHaveLength(BROWSER_ELEMENT_LABEL_MAX_CHARS);
    expect(snapshot.truncated).toBe(true);
  });

  it("never splits a surrogate pair at the budget boundary", () => {
    const snapshot = snapshotOf({
      probe: {
        title: "t",
        text: `a${"😀".repeat(BROWSER_SNAPSHOT_TEXT_MAX_CHARS)}`,
        elements: [],
      },
    });

    const last = snapshot.text.charCodeAt(snapshot.text.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    expect(snapshot.text.length).toBeLessThanOrEqual(BROWSER_SNAPSHOT_TEXT_MAX_CHARS);
    expect(snapshot.text.startsWith("a😀")).toBe(true);
  });
});

describe("browser snapshot generation gate", () => {
  it("accepts the first snapshot and only strictly newer ones for the same tab", () => {
    const first = snapshotOf();
    const newer = { ...first, generation: 2 };
    const stale = { ...first, generation: 1 };
    const otherTab = { ...first, tabId: parseBrowserTabId("tab_2"), generation: 9 };

    expect(isNewerBrowserSnapshot(undefined, first)).toBe(true);
    expect(isNewerBrowserSnapshot(first, newer)).toBe(true);
    expect(isNewerBrowserSnapshot(first, stale)).toBe(false);
    expect(isNewerBrowserSnapshot(first, otherTab)).toBe(false);
  });
});
