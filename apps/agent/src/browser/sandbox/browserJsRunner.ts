/**
 * BrowserUse 的父线程运行器：启动一次性 Worker，把沙盒请求映射到 BrowserExecutionPort，
 * 硬超时或取消时 terminate。截图在父线程收集，不写入 transcript。
 */

import { Worker } from "node:worker_threads";
import {
  BROWSER_EVAL_RESULT_MAX_CHARS,
  type BrowserScreenshot,
  parseBrowserTabId,
} from "@answra/shared/schema";
import type { BrowserExecutionPort } from "../ports/browserExecutionPort";
import type {
  BrowserJsWorkerCall,
  BrowserJsWorkerData,
  BrowserJsWorkerDone,
  BrowserJsWorkerResponse,
} from "./protocol";

/** 单次工具调用的硬上限；到点 terminate Worker，不留跑飞代码。 */
export const BROWSER_JS_TIMEOUT_MS = 30_000;

export interface BrowserJsRunResult {
  /** 模型可见的文本结果（脚本 return 值的字符串化，或错误说明）。 */
  readonly text: string;
  /** 本次调用产生的截图，交给调用方注入下一次模型请求。 */
  readonly images: readonly BrowserScreenshot[];
}

interface RunOptions {
  readonly port: BrowserExecutionPort;
  readonly workerPath: string;
  readonly code: string;
  readonly signal: AbortSignal;
}

export async function runBrowserJs({
  port,
  workerPath,
  code,
  signal,
}: RunOptions): Promise<BrowserJsRunResult> {
  const images: BrowserScreenshot[] = [];
  const data: BrowserJsWorkerData = { code };
  const worker = new Worker(workerPath, { workerData: data });

  return await new Promise<BrowserJsRunResult>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(
      () => finishError(new Error("browser-js-timeout")),
      BROWSER_JS_TIMEOUT_MS,
    );
    const onAbort = (): void => finishError(new Error("browser-js-aborted"));
    signal.addEventListener("abort", onAbort, { once: true });

    function cleanup(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }

    function finish(value: BrowserJsRunResult): void {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate().catch(() => undefined);
      resolve(value);
    }

    function finishError(error: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate().catch(() => undefined);
      reject(error);
    }

    worker.on("message", (message: unknown) => {
      const reply = message as BrowserJsWorkerCall | BrowserJsWorkerDone;
      if (reply?.kind === "call") {
        void handleCall(reply).then(
          (value) => {
            if (settled) return;
            const response: BrowserJsWorkerResponse = {
              kind: "call-result",
              id: reply.id,
              ok: true,
              value,
            };
            worker.postMessage(response);
          },
          (error: unknown) => {
            if (settled) return;
            const response: BrowserJsWorkerResponse = {
              kind: "call-result",
              id: reply.id,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
            worker.postMessage(response);
          },
        );
        return;
      }
      if (reply?.kind !== "done") return;
      if (reply.ok) {
        finish({ text: bound(reply.value), images });
      } else {
        finishError(new Error(reply.error));
      }
    });

    worker.on("error", (error) =>
      finishError(error instanceof Error ? error : new Error(String(error))),
    );
    worker.on("exit", (exitCode) => {
      if (!settled) finishError(new Error(`browser-js-worker-exit-${exitCode}`));
    });

    async function handleCall(call: BrowserJsWorkerCall): Promise<unknown> {
      const [first, second, third, fourth] = call.args;
      switch (call.method) {
        case "listTabs":
          return await port.listTabs();
        case "openTab":
          return await port.openTab(typeof first === "string" ? first : undefined);
        case "closeTab":
          port.closeTab(parseBrowserTabId(String(first)));
          return null;
        case "selectTab":
          port.selectTab(parseBrowserTabId(String(first)));
          return null;
        case "snapshot":
          return await port.snapshot(parseBrowserTabId(String(first)));
        case "screenshot": {
          const image = await port.screenshot(parseBrowserTabId(String(first)), second === true);
          images.push(image);
          return `已截图（${image.width}x${image.height}）`;
        }
        case "evaluate":
          return await port.evaluate(parseBrowserTabId(String(second)), String(first));
        case "click":
          return await port.click(
            parseBrowserTabId(String(first)),
            String(second),
            asOptional(third),
          );
        case "fill":
          return await port.fill(
            parseBrowserTabId(String(first)),
            String(second),
            String(third),
            asOptional(fourth),
          );
        default:
          throw new Error(`browser-js-unknown-helper: ${call.method}`);
      }
    }
  });
}

function asOptional(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function bound(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > BROWSER_EVAL_RESULT_MAX_CHARS
    ? `${text.slice(0, BROWSER_EVAL_RESULT_MAX_CHARS)}\n…[已截断]`
    : text;
}
