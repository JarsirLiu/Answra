import { BROWSER_SEARCH_BASE_URL } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { BROWSER_NEW_TAB_URL, displayBrowserUrl } from "../src/main/browser/session/newTabPage";

const NEW_TAB_HTML = decodeURIComponent(
  BROWSER_NEW_TAB_URL.slice("data:text/html;charset=utf-8,".length),
);

describe("new tab page", () => {
  it("opens homepage searches in a new tab instead of replacing the page", () => {
    expect(NEW_TAB_HTML).toContain("window.open(");
    expect(NEW_TAB_HTML).toContain(BROWSER_SEARCH_BASE_URL);
    expect(NEW_TAB_HTML).not.toContain('action="');
  });

  it("hides a re-serialized new tab URL from the address bar", () => {
    // Chromium 可能改写 data URL 的大小写/编码；按前缀识别，不依赖字节全等。
    expect(displayBrowserUrl("data:text/html;charset=UTF-8,%3Chtml%3E%3C/html%3E")).toBe("");
    expect(displayBrowserUrl("https://example.com/")).toBe("https://example.com/");
  });
});
