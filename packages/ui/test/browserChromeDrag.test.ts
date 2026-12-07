import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `-webkit-app-region` 没有可断言的运行时行为，jsdom 也不实现拖拽窗口。
 * 这里只锁结构契约：页签条是拖拽区，标签/按钮不再吞掉拖拽，滚动容器不能整块 no-drag。
 * 曾经 `.browser-tabs` 被设成 no-drag，导致标签右侧整片空白都拖不动窗口。
 */
const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/surfaces/BrowserWindow.css"),
  "utf8",
);

function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`missing rule: ${selector}`);
  const end = css.indexOf("}", start);
  if (end < 0) throw new Error(`unterminated rule: ${selector}`);
  return css.slice(start, end);
}

describe("browser chrome drag regions", () => {
  it("keeps the tab strip draggable while individual tabs stay clickable", () => {
    expect(rule(".browser-tabstrip")).toContain("-webkit-app-region: drag");
    expect(rule(".browser-tab")).toContain("-webkit-app-region: no-drag");
    expect(rule(".browser-new-tab")).toContain("-webkit-app-region: no-drag");
  });

  it("does not make the tab scroll container swallow window dragging", () => {
    expect(rule(".browser-tabs")).not.toContain("-webkit-app-region: no-drag");
  });

  it("keeps the toolbar non-draggable so the omnibox receives input", () => {
    expect(rule(".browser-toolbar")).toContain("-webkit-app-region: no-drag");
  });
});
