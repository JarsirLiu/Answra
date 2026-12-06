/**
 * 外壳排版夹具：用真实 Chromium 验证「渲染出来才成立」的结论。
 *
 * 这里只写关系型断言（谁比谁高、谁落在谁里面），不写绝对像素值：
 * 换字体、换 DPI、换浏览器小版本都不应让这些结论失效。
 * 对应 docs/notes/implemented/testing/2026-12-06-ui-layout-observation-channel.md。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../../src/app/FloatingBarApp";
import { installLayoutBridge, type LayoutBridge, lastReportedSize, shellElement } from "./harness";

let bridge: LayoutBridge;

beforeEach(() => {
  bridge = installLayoutBridge();
});

/** 渲染外壳并等排版定型：字体未就绪时文本宽度与换行还会变。 */
async function renderShell(): Promise<void> {
  render(<FloatingBarApp />);
  await document.fonts.ready;
  await waitFor(() => expect(shellElement().offsetHeight).toBeGreaterThan(0));
}

async function openSettingsPanel(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
  await screen.findByRole("tab", { name: "设置" });
}

describe("shell layout", () => {
  it("keeps the collapsed shell inside the viewport without horizontal overflow", async () => {
    await renderShell();
    const root = shellElement();
    const rect = root.getBoundingClientRect();

    expect(rect.width).toBeGreaterThan(0);
    expect(rect.width).toBeLessThanOrEqual(window.innerWidth);
    expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
  });

  it("reports the real shell size through fitContent", async () => {
    await renderShell();
    const root = shellElement();

    await vi.waitFor(() => {
      expect(lastReportedSize(bridge)).toEqual({
        width: root.offsetWidth,
        height: root.offsetHeight,
      });
    });
  });

  it("re-reports the new height after a panel opens", async () => {
    await renderShell();
    const collapsedHeight = shellElement().offsetHeight;

    await openSettingsPanel();

    await waitFor(() => expect(shellElement().offsetHeight).toBeGreaterThan(collapsedHeight));
    await vi.waitFor(() => {
      expect(lastReportedSize(bridge)?.height).toBe(shellElement().offsetHeight);
    });
  });

  it("overlays the mode menu without growing the shell and keeps it inside the shell", async () => {
    await renderShell();
    await openSettingsPanel();
    const heightBeforeMenu = shellElement().offsetHeight;

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    const menu = await screen.findByRole("menu", { name: "工作模式" });

    expect(shellElement().offsetHeight).toBe(heightBeforeMenu);

    const shellRect = shellElement().getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    expect(menuRect.top).toBeGreaterThanOrEqual(shellRect.top);
    expect(menuRect.bottom).toBeLessThanOrEqual(shellRect.bottom);
    expect(menuRect.left).toBeGreaterThanOrEqual(shellRect.left);
    expect(menuRect.right).toBeLessThanOrEqual(shellRect.right);
  });

  it("keeps the keyboard focus ring visible on shell buttons", async () => {
    await renderShell();
    const button = screen.getByRole("button", { name: "打开设置" });

    button.focus();

    expect(button.matches(":focus-visible")).toBe(true);
    expect(Number.parseFloat(getComputedStyle(button).outlineWidth)).toBeGreaterThan(0);
  });
});
