/**
 * 布局夹具的平台桥。
 *
 * `FloatingBarApp` 在未显式传入 `bridge` 时读取 `globalThis.answra`；这里提供一个
 * 最小的可断言实现：`fitContent` 记录真实入参，其余成员只保证外壳渲染不需要额外分支。
 */
import type { Mock } from "vitest";
import { vi } from "vitest";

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
