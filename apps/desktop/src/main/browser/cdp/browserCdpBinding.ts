/**
 * 单个标签的 CDP 绑定：整个仓库唯一允许 attach / sendCommand 的地方。
 *
 * 这是 Electron 的物理边界——agent 进程没有 `webContents`，所以执行留在这里；
 * 协议之外的决策（何时抓取、如何截断、快照失效）在 `@answra/agent` 的 browser 核心。
 *
 * 调用方必须遵守：导航/刷新前 `detach()`，关闭标签或页面销毁时 `dispose()`。
 * 本模块不做重试、不盲目 rebind：`Object has been destroyed` 之后直接关闭绑定。
 */
import { BROWSER_SCREENSHOT_MAX_EDGE } from "@answra/shared";
import type { WebContents } from "electron";

const CDP_PROTOCOL_VERSION = "1.3";

export interface BrowserCdpBinding {
  /** 懒 attach；同一绑定只允许一个 attach flight。 */
  ensureAttached(): Promise<void>;
  /** 只读命令执行；未 attach 时先 attach。 */
  evaluate(expression: string): Promise<unknown>;
  /** 等待 Promise / 异步表达式的求值；只供浏览器 JS 工具使用。 */
  evaluateAsync(expression: string): Promise<unknown>;
  /** 页面截图，返回 base64 jpeg 与像素尺寸；不写盘。 */
  captureScreenshot(options: {
    fullPage?: boolean;
  }): Promise<{ data: string; width: number; height: number }>;
  /** 主动断开（导航前调用），之后仍可重新 attach。 */
  detach(): void;
  /** 永久关闭（标签关闭或页面销毁）；后续调用一律失败。 */
  dispose(): void;
  isAttached(): boolean;
}

export function createBrowserCdpBinding(contents: WebContents): BrowserCdpBinding {
  let attachFlight: Promise<void> | undefined;
  let disposed = false;

  function isAttached(): boolean {
    return !disposed && !contents.isDestroyed() && contents.debugger.isAttached();
  }

  function detach(): void {
    if (contents.isDestroyed() || !contents.debugger.isAttached()) return;
    try {
      contents.debugger.detach();
    } catch {
      // 已断开或正在销毁：断开本身没有副作用需要补偿。
    }
  }

  function dispose(): void {
    disposed = true;
    detach();
  }

  async function ensureAttached(): Promise<void> {
    if (disposed || contents.isDestroyed()) {
      dispose();
      throw new Error("browser-cdp-closed");
    }
    if (contents.debugger.isAttached()) return;
    attachFlight ??= attachOnce().finally(() => {
      attachFlight = undefined;
    });
    return attachFlight;
  }

  async function attachOnce(): Promise<void> {
    try {
      contents.debugger.attach(CDP_PROTOCOL_VERSION);
    } catch (error) {
      detach();
      throw toBrowserCdpError("attach-failed", error);
    }
  }

  async function evaluate(expression: string): Promise<unknown> {
    return evaluateWith(expression, false);
  }

  async function evaluateWith(expression: string, awaitPromise: boolean): Promise<unknown> {
    await ensureAttached();
    if (disposed || contents.isDestroyed() || !contents.debugger.isAttached()) {
      dispose();
      throw new Error("browser-cdp-closed");
    }
    try {
      const response = await contents.debugger.sendCommand("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise,
      });
      const payload = response as { exceptionDetails?: unknown };
      if (payload.exceptionDetails !== undefined) {
        const detail = (
          payload.exceptionDetails as { text?: string; exception?: { description?: string } }
        ).exception?.description;
        throw new Error(detail ?? "browser-eval-exception");
      }
      return readRemoteValue(response);
    } catch (error) {
      if (isDestroyedError(error)) dispose();
      throw toBrowserCdpError("evaluate-failed", error);
    }
  }

  async function evaluateAsync(expression: string): Promise<unknown> {
    return evaluateWith(expression, true);
  }

  async function captureScreenshot(options: {
    fullPage?: boolean;
  }): Promise<{ data: string; width: number; height: number }> {
    await ensureAttached();
    if (disposed || contents.isDestroyed() || !contents.debugger.isAttached()) {
      dispose();
      throw new Error("browser-cdp-closed");
    }
    try {
      const metrics = await contents.debugger.sendCommand("Page.getLayoutMetrics");
      const layout = metrics as {
        cssLayoutViewport?: { clientWidth?: number; clientHeight?: number };
        cssContentSize?: { width?: number; height?: number };
      };
      const fullPage = options.fullPage === true;
      const viewport = layout.cssLayoutViewport;
      const content = layout.cssContentSize;
      const width = Math.max(
        1,
        Math.round(
          (fullPage ? content?.width : viewport?.clientWidth) ?? viewport?.clientWidth ?? 1,
        ),
      );
      const height = Math.max(
        1,
        Math.round(
          (fullPage ? content?.height : viewport?.clientHeight) ?? viewport?.clientHeight ?? 1,
        ),
      );
      const scale = Math.min(1, BROWSER_SCREENSHOT_MAX_EDGE / Math.max(width, height));
      const response = await contents.debugger.sendCommand("Page.captureScreenshot", {
        format: "jpeg",
        quality: 80,
        captureBeyondViewport: fullPage,
        clip: { x: 0, y: 0, width, height, scale },
      });
      const data = (response as { data?: unknown }).data;
      if (typeof data !== "string" || data.length === 0)
        throw new Error("browser-cdp-screenshot-empty");
      return {
        data,
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
      };
    } catch (error) {
      if (isDestroyedError(error)) dispose();
      throw toBrowserCdpError("screenshot-failed", error);
    }
  }

  return {
    ensureAttached,
    evaluate,
    evaluateAsync,
    captureScreenshot,
    detach,
    dispose,
    isAttached,
  };
}

/** CDP 回包只取 `result.value`；结构不符交由 agent 的 probe 校验 fail-closed。 */
function readRemoteValue(response: unknown): unknown {
  if (typeof response !== "object" || response === null) return undefined;
  const result = (response as { result?: unknown }).result;
  if (typeof result !== "object" || result === null) return undefined;
  return (result as { value?: unknown }).value;
}

function isDestroyedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("destroyed");
}

function toBrowserCdpError(kind: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(`browser-cdp-${kind}: ${detail}`);
}
