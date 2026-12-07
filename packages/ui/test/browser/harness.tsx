/**
 * 布局夹具的平台桥与外壳渲染入口。
 *
 * `FloatingBarApp` 在未显式传入 `bridge` 时读取 `globalThis.answra`；这里提供一个
 * 最小的可断言实现：`fitContent` 记录真实入参，其余成员只保证外壳渲染不需要额外分支。
 *
 * 排版与可访问性两组用例共用这一套渲染入口，避免各写一份「等字体就绪」的等待逻辑：
 * 字体未就绪时文本宽度与换行还会变，扫描与几何测量都会读到中间态。
 */
import type { DesktopBridge } from "@answra/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Mock } from "vitest";
import { expect, vi } from "vitest";
import { FloatingBarApp } from "../../src/app/FloatingBarApp";

export interface LayoutBridge {
  /** 外壳尺寸上报：断言它的入参与 `.overlay-root` 的真实尺寸一致。 */
  readonly fitContent: Mock<(size: { width: number; height: number }) => void>;
  readonly close: Mock<() => void>;
}

export function installLayoutBridge(): LayoutBridge {
  const fitContent = vi.fn<(size: { width: number; height: number }) => void>();
  const close = vi.fn<() => void>();
  const bridge = {
    fitContent,
    close,
    onAmbientColor: vi.fn(() => () => {}),
    setAmbientFollow: vi.fn(),
  };
  Object.defineProperty(window, "answra", {
    configurable: true,
    writable: true,
    value: bridge,
  });
  return { fitContent, close };
}

/** 外壳根节点。选不到说明渲染路径变了，应当直接失败而不是静默跳过。 */
export function shellElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".overlay-root");
  if (!element) throw new Error("外壳未渲染：找不到 .overlay-root");
  return element;
}

/** 最近一次上报的尺寸；没有上报过返回 undefined。 */
export function lastReportedSize(
  bridge: LayoutBridge,
): { width: number; height: number } | undefined {
  return bridge.fitContent.mock.calls.at(-1)?.[0];
}

/**
 * 渲染外壳并等排版定型：字体未就绪时文本宽度与换行还会变。
 * 传入桥接时走 props，便于用例预置会话快照；不传则读 `window.answra`。
 */
export async function renderShell(bridge?: DesktopBridge): Promise<void> {
  render(<FloatingBarApp bridge={bridge} />);
  await document.fonts.ready;
  await waitFor(() => expect(shellElement().offsetHeight).toBeGreaterThan(0));
}

/** 打开设置面板并等它落到 DOM。 */
export async function openSettingsPanel(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
  await screen.findByRole("tab", { name: "设置" });
}
