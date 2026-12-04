/** ripgrep 执行：Agent 进程内直跑，或经 worker_threads 隔离 WASI。 */

import { Worker } from "node:worker_threads";
import { ripgrep } from "ripgrep";
import { ToolExecutionError } from "../../../executor/result";
import { createRipgrepOutputCollector, GREP_MAX_RAW_OUTPUT_BYTES } from "./boundedOutput";

export interface RipgrepResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** 输出达到字节上限，`stdout` 只是前缀，结果不完整。 */
  readonly overflow: boolean;
}

interface GrepWorkerResponse {
  readonly ok: boolean;
  readonly code?: number;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly overflow?: boolean;
  readonly error?: string;
}

export async function runRipgrep(
  args: readonly string[],
  searchRoot: string,
  workerPath: string | undefined,
  signal: AbortSignal,
): Promise<RipgrepResult> {
  if (workerPath) return runRipgrepInWorker(args, searchRoot, workerPath, signal);
  try {
    const collector = createRipgrepOutputCollector(GREP_MAX_RAW_OUTPUT_BYTES);
    const result = await ripgrep(args, {
      buffer: true,
      stdout: collector.stream,
      preopens: { ".": searchRoot },
    });
    const { text, overflow } = collector.result();
    return { code: result.code, stdout: text, stderr: result.stderr, overflow };
  } catch (error) {
    throw new ToolExecutionError("handler-failed", errorMessage(error));
  }
}

export function createRipgrepError(stderr: string): ToolExecutionError {
  const detail = stderr.trim() || "ripgrep 执行失败";
  if (/regex parse error|error parsing glob|unrecognized flag/i.test(detail)) {
    return new ToolExecutionError("invalid-input", detail);
  }
  return new ToolExecutionError("handler-failed", detail);
}

function runRipgrepInWorker(
  args: readonly string[],
  searchRoot: string,
  workerPath: string,
  signal: AbortSignal,
): Promise<RipgrepResult> {
  if (signal.aborted) {
    return Promise.reject(new ToolExecutionError("aborted", "工具调用已取消"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let worker: Worker;
    try {
      worker = new Worker(workerPath, { workerData: { args, searchRoot } });
    } catch (error) {
      reject(new ToolExecutionError("handler-failed", errorMessage(error)));
      return;
    }

    const cleanup = (): void => {
      signal.removeEventListener("abort", onAbort);
    };
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      action();
    };
    const onAbort = (): void => {
      settle(() => reject(new ToolExecutionError("aborted", "工具调用已取消")));
    };

    signal.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (message: GrepWorkerResponse) => {
      settle(() => {
        if (!message.ok) {
          reject(new ToolExecutionError("handler-failed", message.error ?? "Grep worker 失败"));
          return;
        }
        resolve({
          code: message.code ?? 2,
          stdout: message.stdout ?? "",
          stderr: message.stderr ?? "",
          overflow: message.overflow ?? false,
        });
      });
    });
    worker.once("error", (error) => {
      settle(() => reject(new ToolExecutionError("handler-failed", errorMessage(error))));
    });
    worker.once("exit", (code) => {
      settle(() => reject(new ToolExecutionError("handler-failed", `Grep worker 退出码 ${code}`)));
    });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Grep 执行失败";
}
