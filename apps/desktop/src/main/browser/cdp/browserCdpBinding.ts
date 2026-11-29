/**
 * 单个标签的 CDP 绑定：整个仓库唯一允许 attach / sendCommand 的地方。
 *
 * 这是 Electron 的物理边界——agent 进程没有 `webContents`，所以执行留在这里；
 * 协议之外的决策（何时抓取、如何截断、快照失效）在 `@answra/agent` 的 browser 核心。
 *
 * 调用方必须遵守：导航/刷新前 `detach()`，关闭标签或页面销毁时 `dispose()`。
 * 本模块不做重试、不盲目 rebind：`Object has been destroyed` 之后直接关闭绑定。
 */
import type { WebContents } from "electron";

const CDP_PROTOCOL_VERSION = "1.3";

export interface BrowserCdpBinding {
  /** 懒 attach；同一绑定只允许一个 attach flight。 */
  ensureAttached(): Promise<void>;
  /** 只读命令执行；未 attach 时先 attach。 */
  evaluate(expression: string): Promise<unknown>;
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
    await ensureAttached();
    if (disposed || contents.isDestroyed() || !contents.debugger.isAttached()) {
      dispose();
      throw new Error("browser-cdp-closed");
    }
    try {
      const response = await contents.debugger.sendCommand("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: false,
      });
      return readRemoteValue(response);
    } catch (error) {
      if (isDestroyedError(error)) dispose();
      throw toBrowserCdpError("evaluate-failed", error);
    }
  }

  return { ensureAttached, evaluate, detach, dispose, isAttached };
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
