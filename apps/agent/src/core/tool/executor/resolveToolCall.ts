/** 一次模型工具调用的执行判定：有可执行定义才交给执行器，其余写成失败结果。 */
import type { ToolSet } from "ai";
import { type ModelToolCall, type ToolResultFailure, unknownToolFailure } from "../contracts";

export type ToolCallResolution =
  | {
      readonly status: "executable";
      readonly execute: NonNullable<ToolSet[string]["execute"]>;
    }
  | {
      readonly status: "unavailable";
      readonly failure: ToolResultFailure;
    };

/**
 * 不抛异常：模型可以调用任何名字，执行层只决定“能不能执行”。
 * 未下发或没有本地执行器都归为 `unavailable`，由调用方写失败结果后继续。
 */
export function resolveToolCall(
  tools: ToolSet | undefined,
  call: ModelToolCall,
): ToolCallResolution {
  const definition = tools?.[call.toolName];
  if (definition?.execute === undefined) {
    return { status: "unavailable", failure: unknownToolFailure(call.toolName) };
  }
  return { status: "executable", execute: definition.execute };
}
