import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER_TABSTRIP_HEIGHT, BROWSER_TOOLBAR_HEIGHT } from "@answra/shared";
import { describe, expect, it } from "vitest";

/**
 * 页签条/工具栏高度在两处各定义一次：共享常量（原生 view 让位与 titleBarOverlay 高度）
 * 与 CSS 令牌（DOM chrome 的实际高度）。二者必须相等，否则原生页面会被盖住或留白。
 * 此前 chrome 高度写死且两处各写一份，改一处就漂移；这里直接锁死数值一致。
 */
const tokens = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/styles/tokens.css"),
  "utf8",
);

function tokenPixels(name: string): number[] {
  const matches = [...tokens.matchAll(new RegExp(`${name}:\\s*(\\d+)px`, "g"))];
  if (matches.length === 0) throw new Error(`missing token: ${name}`);
  return matches.map((match) => Number(match[1]));
}

describe("browser chrome metrics", () => {
  it("keeps token heights in sync with the shared chrome constants", () => {
    for (const value of tokenPixels("--browser-tabstrip-h")) {
      expect(value).toBe(BROWSER_TABSTRIP_HEIGHT);
    }
    for (const value of tokenPixels("--browser-toolbar-h")) {
      expect(value).toBe(BROWSER_TOOLBAR_HEIGHT);
    }
  });
});
