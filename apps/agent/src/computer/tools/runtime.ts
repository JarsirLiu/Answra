/** 桌面工具共用的执行管道：校验、单次命令执行、截图入队与失败投影。 */
import {
  COMPUTER_EXECUTE_TIMEOUT_MS,
  type ComputerExecuteCommand,
  type ComputerExecuteErrorCode,
  type ComputerExecuteResult,
} from "@answra/shared/schema";
import { enqueuePendingImages } from "../../core/attachment/pendingImages";
import type {
  ToolContext,
  ToolFailureCode,
  ToolHandlerFailure,
  ToolResultFailure,
} from "../../core/tool/contracts";
import type { ComputerExecutionPort } from "../ports/computerExecutionPort";
import {
  describeComputerCommand,
  formatComputerFailure,
  formatComputerObservation,
} from "./format";

/** 工具层超时略大于适配器单次命令超时，让超时先以可读观察返回给模型。 */
export const COMPUTER_TOOL_TIMEOUT_MS = COMPUTER_EXECUTE_TIMEOUT_MS + 15_000;

export interface ComputerToolOutput {
  readonly text: string;
  readonly imageCount: number;
  readonly failure?: {
    readonly code: ComputerExecuteErrorCode;
    readonly message: string;
  };
  readonly guide?: boolean;
}

export interface ExecuteComputerToolOptions {
  readonly port: ComputerExecutionPort;
  readonly command: ComputerExecuteCommand;
  readonly context: ToolContext;
}

export async function executeComputerTool({
  port,
  command,
  context,
}: ExecuteComputerToolOptions): Promise<ComputerToolOutput> {
  const startedAt = Date.now();
  const action = describeComputerCommand(command);
  if (context.signal.aborted) {
    return failureOutput({
      action,
      code: "cancelled",
      message: "桌面动作已取消",
      elapsedMs: Date.now() - startedAt,
    });
  }

  let result: ComputerExecuteResult;
  try {
    result = await port.execute(command, { signal: context.signal });
  } catch (error) {
    return failureOutput({
      action,
      code: context.signal.aborted ? "cancelled" : "action-failed",
      message: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - startedAt,
    });
  }

  const elapsedMs = Date.now() - startedAt;
  if (!result.ok) {
    return failureOutput({
      action,
      code: result.code,
      message: result.message,
      elapsedMs,
      ...(result.completedSteps === undefined ? {} : { completedSteps: result.completedSteps }),
      ...(result.failedStepIndex === undefined ? {} : { failedStepIndex: result.failedStepIndex }),
      ...(result.steps === undefined ? {} : { steps: result.steps }),
    });
  }

  if ("guide" in result) {
    return {
      text:
        result.guide.elements.length === 0
          ? "已清除屏幕引导标注。"
          : "已显示屏幕引导标注。用户操作电脑后标注会自动消失。",
      imageCount: 0,
      guide: true,
    };
  }

  const observation = result.observation;
  enqueuePendingImages(context.sessionId, [
    {
      source: "computer",
      mediaType: observation.screenshot.mediaType,
      base64: observation.screenshot.base64,
      ...(observation.region === undefined ? { keepForTurn: true } : {}),
    },
  ]);
  const queueWaitMs = Math.max(0, observation.actionStartedAt - startedAt);
  return {
    text: formatComputerObservation(observation, { action, elapsedMs, queueWaitMs }),
    imageCount: 1,
  };
}

export function computerToolFailure(output: ComputerToolOutput): ToolResultFailure | undefined {
  if (output.failure === undefined) return undefined;
  return {
    code: toolFailureCode(output.failure.code),
    message: `桌面操作失败（${output.failure.code}）：${output.failure.message}`,
  };
}

export function computerModelContent(output: ComputerToolOutput): string {
  return output.text;
}

export function invalidComputerInput(message: string): ToolHandlerFailure {
  return { ok: false, code: "invalid-input", message };
}

export function formatValidationError(error: {
  readonly issues: readonly {
    readonly path: readonly PropertyKey[];
    readonly message: string;
  }[];
}): string {
  const issue = error.issues[0];
  if (issue === undefined) return "参数不合法";
  const path = issue.path.map((part) => String(part)).join(".");
  return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
}

function failureOutput(input: {
  action: string;
  code: ComputerExecuteErrorCode;
  message: string;
  elapsedMs: number;
  completedSteps?: number;
  failedStepIndex?: number;
  steps?: NonNullable<Extract<ComputerExecuteResult, { ok: false }>["steps"]>;
}): ComputerToolOutput {
  return {
    text: formatComputerFailure(input),
    imageCount: 0,
    failure: { code: input.code, message: input.message },
  };
}

function toolFailureCode(code: ComputerExecuteErrorCode): ToolFailureCode {
  switch (code) {
    case "timeout":
      return "timeout";
    case "cancelled":
      return "aborted";
    case "invalid-command":
      return "invalid-input";
    default:
      return "operation-failed";
  }
}
