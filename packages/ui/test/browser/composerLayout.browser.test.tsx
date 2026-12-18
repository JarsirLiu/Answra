/**
 * L2 排版几何：输入框单行起步、随内容增高、三行封顶；动作切换不改变底栏高度。
 *
 * 回归对象是 2026-12-04 的 composer 预占三行高度、2026-12-18 的双主操作圆钮，
 * 以及 ghost 停止退化成无轮廓小方块的输入区按钮漂移：jsdom 只能断言 `rows=1`
 * 与类名，真实高度、描边圆环与按钮占位必须由排版引擎证明。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConversationComposer } from "../../src/components/panels/ConversationComposer";
import { createConversationBridge } from "../support/floatingBarHarness";
import { renderShell } from "./harness";

function lineHeightOf(element: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(element).lineHeight);
}

function lines(count: number): string {
  return Array.from({ length: count }, (_, index) => `第 ${index + 1} 行`).join("\n");
}

function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`缺少元素：${selector}`);
  return element;
}

function expectInside(container: HTMLElement, child: HTMLElement): void {
  const box = container.getBoundingClientRect();
  const childBox = child.getBoundingClientRect();
  expect(childBox.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(childBox.right).toBeLessThanOrEqual(box.right + 1);
  expect(childBox.top).toBeGreaterThanOrEqual(box.top - 1);
  expect(childBox.bottom).toBeLessThanOrEqual(box.bottom + 1);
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

  it("keeps the footer height stable and actions inside the composer across action states", async () => {
    await renderShell(createConversationBridge());
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));

    const input = await screen.findByRole("textbox", { name: "补充问题" });
    const composer = requireElement(".conversation-composer");
    const footer = requireElement(".conversation-composer-footer");
    const idleHeight = footer.getBoundingClientRect().height;

    fireEvent.change(input, { target: { value: "第一条" } });
    const send = screen.getByRole("button", { name: "发送消息" });
    expect(send).toBeEnabled();
    expect(footer.getBoundingClientRect().height).toBeCloseTo(idleHeight, 0);
    expectInside(composer, send);

    fireEvent.click(send);
    const stop = await screen.findByRole("button", { name: "停止回复" });
    expect(stop).toHaveClass("surface-control--primary");
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    expect(footer.getBoundingClientRect().height).toBeCloseTo(idleHeight, 0);
    expectInside(composer, stop);

    fireEvent.change(input, { target: { value: "补充一句" } });
    const followUpSend = screen.getByRole("button", { name: "发送消息" });
    const secondaryStop = screen.getByRole("button", { name: "停止回复" });
    expect(secondaryStop).toHaveClass("surface-control--outline");
    // ghost 停止不是飘在输入区里的小方块：描边圆环 + 与主发送同径，一对按钮同族。
    expect(getComputedStyle(secondaryStop).boxShadow).toContain("inset");
    expect(secondaryStop.getBoundingClientRect().width).toBeCloseTo(
      followUpSend.getBoundingClientRect().width,
      0,
    );
    expect(footer.getBoundingClientRect().height).toBeCloseTo(idleHeight, 0);
    expectInside(composer, followUpSend);
    expectInside(composer, secondaryStop);
    expect(secondaryStop.getBoundingClientRect().right).toBeLessThanOrEqual(
      followUpSend.getBoundingClientRect().left + 1,
    );
  });

  it("fits primary send and secondary stop in the compact composer", () => {
    const view = render(
      <div style={{ width: 220 }}>
        <ConversationComposer
          compact
          inputLabel="输入消息"
          placeholder="输入问题"
          showAttachmentButton={false}
          state={{ kind: "responding", hasContent: true }}
          value="补充一句"
        />
      </div>,
    );
    const composer = view.container.querySelector<HTMLElement>(".conversation-composer");
    if (!composer) throw new Error("缺少元素：.conversation-composer");

    const send = screen.getByRole("button", { name: "发送消息" });
    const stop = screen.getByRole("button", { name: "停止回复" });
    expect(stop).toHaveClass("surface-control--outline");
    // 紧凑输入区的动作钮走 sm 档（--control-h-sm），主次同径。
    expect(send.getBoundingClientRect().width).toBeCloseTo(22, 0);
    expect(stop.getBoundingClientRect().width).toBeCloseTo(22, 0);
    expectInside(composer, send);
    expectInside(composer, stop);
  });
});
