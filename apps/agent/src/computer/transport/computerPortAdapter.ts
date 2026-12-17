/**
 * 把平台无关的 ComputerExecutionPort 接到 worker 线协议上的窄适配器。
 * 工具语义在 agent 进程；这里只负责把命令封装成 `computer-execute` 帧、等待配对的
 * `computer-execute-result`，并在超时/取消/关闭时发送 `computer-execute-cancel`
 * 撤销 desktop 侧的排队或当前动作。它只认识共享 schema 冻结的命令集合，不是通用
 * 反向 RPC。
 */
import {
  COMPUTER_EXECUTE_TIMEOUT_MS,
  type ComputerExecuteCommand,
  type ComputerExecuteResult,
} from "@answra/shared/schema";
import type { AgentCommand, AgentFrame } from "../../worker/protocol";
import type {
  ComputerExecutionOptions,
  ComputerExecutionPort,
} from "../ports/computerExecutionPort";

/** 适配器只需要发送帧的能力，不依赖整个 AgentTransport，避免与 host 反向 import。 */
export interface ComputerFrameTransport {
  send(frame: AgentFrame): void;
}

export interface ComputerPortBridge {
  readonly port: ComputerExecutionPort;
  /** host 收到 `computer-execute-result` 后唯一调用这里完成配对。 */
  resolve(command: Extract<AgentCommand, { type: "computer-execute-result" }>): void;
  /** 进程退出时收口所有在途请求，避免工具永久挂起。 */
  close(): void;
}

export interface ComputerPortBridgeOptions {
  /** 仅测试注入；生产使用共享的 `COMPUTER_EXECUTE_TIMEOUT_MS`。 */
  readonly timeoutMs?: number;
}

interface Pending {
  readonly finish: (
    result: ComputerExecuteResult,
    options?: { readonly notifyDesktop?: boolean },
  ) => void;
}

export function createComputerPortBridge(
  transport: ComputerFrameTransport,
  options: ComputerPortBridgeOptions = {},
): ComputerPortBridge {
  const timeoutMs = options.timeoutMs ?? COMPUTER_EXECUTE_TIMEOUT_MS;
  const pending = new Map<string, Pending>();
  let ordinal = 0;
  let closed = false;

  function notifyCancel(id: string): void {
    try {
      transport.send({ version: 1, type: "computer-execute-cancel", id });
    } catch {
      // 通道已关闭时无需再通知；本地等待仍按取消收口。
    }
  }

  function execute(
    command: ComputerExecuteCommand,
    executionOptions?: ComputerExecutionOptions,
  ): Promise<ComputerExecuteResult> {
    if (closed) return Promise.resolve(cancelledResult("桌面执行通道已关闭"));
    const signal = executionOptions?.signal;
    if (signal?.aborted) return Promise.resolve(cancelledResult("桌面命令已取消"));

    ordinal += 1;
    const id = `computer-${ordinal}`;
    return new Promise<ComputerExecuteResult>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        pending.delete(id);
      };
      const settle = (
        result: ComputerExecuteResult,
        settleOptions?: { readonly notifyDesktop?: boolean },
      ): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (settleOptions?.notifyDesktop === true) notifyCancel(id);
        resolve(result);
      };
      const finish: Pending["finish"] = (result, finishOptions) => settle(result, finishOptions);
      const onAbort = (): void =>
        settle(cancelledResult("桌面命令已取消"), { notifyDesktop: true });

      pending.set(id, { finish });
      timer = setTimeout(
        () =>
          settle(
            { ok: false, code: "timeout", message: `桌面命令超时（${timeoutMs}ms）` },
            {
              notifyDesktop: true,
            },
          ),
        timeoutMs,
      );
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        transport.send({ version: 1, type: "computer-execute", id, command });
      } catch (error) {
        settle({ ok: false, code: "unavailable", message: sendFailureMessage(error) });
      }
    });
  }

  return {
    port: { execute },
    resolve: (command) => {
      const entry = pending.get(command.id);
      if (entry === undefined) return;
      entry.finish(command.result);
    },
    close: () => {
      closed = true;
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) {
        entry.finish(cancelledResult("桌面执行通道已关闭"), { notifyDesktop: true });
      }
    },
  };
}

function cancelledResult(message: string): ComputerExecuteResult {
  return { ok: false, code: "cancelled", message };
}

function sendFailureMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `桌面命令发送失败：${detail}`;
}
