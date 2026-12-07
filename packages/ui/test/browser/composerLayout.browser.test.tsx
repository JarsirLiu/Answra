/**
 * L2 排版几何：输入框单行起步、随内容增高、三行封顶。
 *
 * 回归对象是 2026-12-04 的 composer 预占三行高度：jsdom 只能断言 `rows=1`，
 * 真实高度由 `field-sizing: content` 与 `max-height` 决定，必须由排版引擎证明。
 */
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createConversationBridge } from "../support/floatingBarHarness";
import { renderShell } from "./harness";

function lineHeightOf(element: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(element).lineHeight);
}

function lines(count: number): string {
  return Array.from({ length: count }, (_, index) => `第 ${index + 1} 行`).join("\n");
}

describe("conversation composer layout", () => {
  it("starts at one line, grows with content, and caps at three lines", async () => {
    await renderShell(createConversationBridge());
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));

    const input = await screen.findByRole("textbox", { name: "补充问题" });
    const lineHeight = lineHeightOf(input);
    expect(lineHeight).toBeGreaterThan(0);
    expect(Math.abs(input.offsetHeight - lineHeight)).toBeLessThanOrEqual(1);

    fireEvent.change(input, { target: { value: lines(3) } });
    await vi.waitFor(() => {
      expect(input.offsetHeight).toBeGreaterThan(lineHeight + 1);
    });

    const threeLineHeight = input.offsetHeight;
    expect(Math.abs(threeLineHeight - lineHeight * 3)).toBeLessThanOrEqual(1);

    fireEvent.change(input, { target: { value: lines(8) } });
    await vi.waitFor(() => {
      expect(input.scrollHeight).toBeGreaterThan(input.clientHeight);
    });
    expect(input.offsetHeight).toBe(threeLineHeight);
  });
});
