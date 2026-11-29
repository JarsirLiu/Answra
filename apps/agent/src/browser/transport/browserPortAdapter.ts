/**
 * 把平台无关的 BrowserExecutionPort 接到 worker 线协议上的窄适配器。
 *
 * 工具语义在 agent 进程；这里只负责把四种命令封装成 `browser-execute` 帧、
 * 等待配对的 `browser-execute-result` 并做超时。它不是通用反向 RPC：
 * 命令集合由 `browserExecuteCommandSchema` 冻结，禁止传任意 CDP 方法或脚本。
 */
import type {
  BrowserExecuteCommand,
  BrowserExecuteResult,
  BrowserPageSnapshot,
  BrowserScreenshot,
  BrowserTabId,
} from "@answra/shared/schema";
import type { AgentCommand, AgentFrame } from "../../worker/protocol";
import type { BrowserExecutionPort, BrowserTabDescriptor } from "../ports/browserExecutionPort";

/** 浏览器中一次平台原语的等待上限；超时按取消处理，不重试同一命令。 */
export const BROWSER_EXECUTE_TIMEOUT_MS = 30_000;

/** 适配器只需要发送帧的能力，不依赖整个 AgentTransport，避免与 host 反向 import。 */
export interface BrowserFrameTransport {
  send(frame: AgentFrame): void;
}

export interface BrowserPortBridge {
  readonly port: BrowserExecutionPort;
  /** host 收到 `browser-execute-result` 后唯一调用这里完成配对。 */
  resolve(command: Extract<AgentCommand, { type: "browser-execute-result" }>): void;
  /** 进程退出时拒绝所有在途请求，避免工具永久挂起。 */
  close(): void;
}

interface Pending {
  resolve(result: BrowserExecuteResult): void;
  reject(error: Error): void;
}

export function createBrowserPortBridge(transport: BrowserFrameTransport): BrowserPortBridge {
  const pending = new Map<string, Pending>();
  let ordinal = 0;

  function execute(command: BrowserExecuteCommand): Promise<BrowserExecuteResult> {
    ordinal += 1;
    const id = `browser-${ordinal}`;
    return new Promise<BrowserExecuteResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id) !== true) return;
        reject(new Error(`browser-execute-timeout: ${command.method}`));
      }, BROWSER_EXECUTE_TIMEOUT_MS);
      pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        transport.send({ version: 1, type: "browser-execute", id, command });
      } catch (error) {
        if (pending.delete(id) === true) {
          clearTimeout(timer);
          reject(toError("browser-execute-send-failed", error));
        }
      }
    });
  }

  async function requireSnapshot(command: BrowserExecuteCommand): Promise<BrowserPageSnapshot> {
    const result = await execute(command);
    if (!result.ok) throw new Error(`browser-${result.code}: ${result.message}`);
    if (result.kind !== "snapshot") throw new Error("browser-invalid-result: expected snapshot");
    return result.snapshot;
  }

  async function requireTabs(): Promise<readonly BrowserTabDescriptor[]> {
    const result = await execute({ method: "list-tabs" });
    if (!result.ok) throw new Error(`browser-${result.code}: ${result.message}`);
    if (result.kind !== "tabs") throw new Error("browser-invalid-result: expected tabs");
    return result.tabs;
  }

  async function requireVoid(command: BrowserExecuteCommand): Promise<void> {
    const result = await execute(command);
    if (!result.ok) throw new Error(`browser-${result.code}: ${result.message}`);
    if (result.kind !== "void") throw new Error("browser-invalid-result: expected void");
  }

  const port: BrowserExecutionPort = {
    listTabs: () => requireTabs(),
    openTab: async (url) => {
      const result = await execute({
        method: "new-tab",
        ...(url === undefined ? {} : { url }),
      });
      if (!result.ok) throw new Error(`browser-${result.code}: ${result.message}`);
      if (result.kind !== "tab") throw new Error("browser-invalid-result: expected tab");
      return result.tabId;
    },
    closeTab: (tabId: BrowserTabId) => requireVoid({ method: "close-tab", tabId }),
    selectTab: (tabId: BrowserTabId) => requireVoid({ method: "select-tab", tabId }),
    navigate: (tabId, url) => requireSnapshot({ method: "navigate", tabId, url }),
    snapshot: (tabId) => requireSnapshot({ method: "snapshot", tabId }),
    click: (tabId, ref, label) =>
      requireSnapshot({ method: "click", tabId, ref, ...(label === undefined ? {} : { label }) }),
    fill: (tabId, ref, value, label) =>
      requireSnapshot({
        method: "fill",
        tabId,
        ref,
        value,
        ...(label === undefined ? {} : { label }),
      }),
    evaluate: async (tabId, script) => {
      const result = await execute({ method: "evaluate", tabId, script });
      if (!result.ok) throw new Error(`browser-${result.code}: ${result.message}`);
      if (result.kind !== "evaluation")
        throw new Error("browser-invalid-result: expected evaluation");
      return result.value;
    },
    screenshot: async (tabId, fullPage) => {
      const result = await execute({
        method: "screenshot",
        tabId,
        ...(fullPage === undefined ? {} : { fullPage }),
      });
      if (!result.ok) throw new Error(`browser-${result.code}: ${result.message}`);
      if (result.kind !== "screenshot")
        throw new Error("browser-invalid-result: expected screenshot");
      return result.image as BrowserScreenshot;
    },
  };

  return {
    port,
    resolve: (command) => {
      const entry = pending.get(command.id);
      if (entry === undefined) return;
      pending.delete(command.id);
      entry.resolve(command.result);
    },
    close: () => {
      for (const [id, entry] of pending) {
        pending.delete(id);
        entry.reject(new Error("browser-execute-closed"));
      }
    },
  };
}

function toError(prefix: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(`${prefix}: ${detail}`);
}
