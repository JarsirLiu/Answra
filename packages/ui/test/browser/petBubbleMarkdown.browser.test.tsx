import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { PetOverlayApp } from "../../src/pet/PetOverlayApp";
import { createPetWindowHarness } from "../support/petWindowHarness";

function requireElement(selector: string): Element {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`缺少元素：${selector}`);
  return element;
}

let root: HTMLDivElement;

beforeEach(() => {
  document.documentElement.dataset.surface = "pet";
  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
});

afterEach(async () => {
  root.remove();
  delete document.documentElement.dataset.surface;
  await page.viewport(340, 640);
});

describe("pet bubble markdown rendering", () => {
  it("renders inline markdown in a single compact line", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    harness.pushOverlayView({
      speech: {
        actorId: "conversation.general",
        text: "**完成**：运行 `npm test` 并看 [文档](https://example.com)",
        tone: "reply",
        final: true,
        revision: 1,
      },
      entriesOpen: false,
      contentShiftX: 0,
    });
    await document.fonts.ready;

    const bubble = requireElement(".pet-bubble");
    expect(bubble.innerHTML).not.toContain("**");
    expect(requireElement(".pet-bubble strong").textContent).toBe("完成");
    expect(requireElement(".pet-bubble-code").textContent).toBe("npm test");
    expect(requireElement(".pet-bubble-link").textContent).toBe("文档");
    expect(bubble.textContent).not.toContain("https://example.com");
    expect(bubble.getBoundingClientRect().height).toBeLessThan(40);
    expect(bubble.getBoundingClientRect().width).toBeLessThanOrEqual(244);
    expect(getComputedStyle(bubble).whiteSpace).toBe("nowrap");
  });

  it("clips the opening of a long markdown reply and keeps the end with an ellipsis", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    harness.pushOverlayView({
      speech: {
        actorId: "conversation.general",
        text: `${"**开头**".repeat(40)} **最新结论**`,
        tone: "reply",
        final: true,
        revision: 1,
      },
      entriesOpen: false,
      contentShiftX: 0,
    });
    await document.fonts.ready;

    const bubble = requireElement(".pet-bubble") as HTMLElement;
    const body = requireElement(".pet-bubble-body");
    const content = requireElement(".pet-bubble-content");
    expect(bubble.dataset.overflow).toBe("true");
    expect(getComputedStyle(requireElement(".pet-bubble-ellipsis")).display).not.toBe("none");
    expect(bubble.getBoundingClientRect().height).toBeLessThan(40);
    expect(bubble.getBoundingClientRect().width).toBeLessThanOrEqual(244);
    // 裁剪开头、右对齐末尾：内容末尾贴住气泡内容区末尾，宽度超出可视区。
    expect(content.getBoundingClientRect().width).toBeGreaterThan(body.clientWidth);
    expect(content.getBoundingClientRect().right).toBeCloseTo(
      body.getBoundingClientRect().right,
      1,
    );
    expect(
      Array.from(document.querySelectorAll(".pet-bubble strong"), (node) => node.textContent),
    ).toContain("最新结论");
  });
});
