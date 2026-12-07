/**
 * 工具调用渲染器测试的共享构造器：只拼装 `ToolCallPart` 与展开动作，
 * 不含断言；按渲染器家族拆分的测试文件共用，避免每个文件复制一份。
 */

import { fireEvent, screen } from "@testing-library/react";
import type { ToolCallPart } from "../../src/components/tool-call/toolCallPart";

export function toolPart(
  toolName: string,
  input?: unknown,
  output?: unknown,
  state: ToolCallPart["state"] = "completed",
  errorText?: string,
): ToolCallPart {
  return {
    id: "tool-1",
    kind: "tool",
    toolCallId: "tool-1",
    toolName,
    state,
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(errorText === undefined ? {} : { errorText }),
  };
}

export function expand(name: RegExp): void {
  fireEvent.click(screen.getByRole("button", { name }));
}
