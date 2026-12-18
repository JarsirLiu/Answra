/** computer.observe：只读桌面观察，返回显示器、活动窗口信息、可选窗口列表与最新整屏截图。 */
import {
  COMPUTER_NORMALIZED_COORDINATE_MAX,
  type ComputerExecuteCommand,
  computerObservationRegionSchema,
} from "@answra/shared/schema";
import type { JSONSchema7 } from "ai";
import { z } from "zod";
import { defineTool, type ToolEntry, type ToolHandlerFailure } from "../../core/tool/contracts";
import { COMPUTER_OBSERVE_TOOL_ID } from "../../core/tool/ids";
import { COMPUTER_OBSERVE_TOOL_NAME } from "../../core/tool/names";
import type { ComputerExecutionPort } from "../ports/computerExecutionPort";
import { COMPUTER_OBSERVE_DESCRIPTION } from "./descriptions";
import {
  COMPUTER_TOOL_TIMEOUT_MS,
  type ComputerToolOutput,
  computerModelContent,
  computerToolFailure,
  executeComputerTool,
  formatValidationError,
  invalidComputerInput,
} from "./runtime";

const observeInputSchema = z.strictObject({
  listWindows: z.boolean().optional(),
  region: computerObservationRegionSchema.optional(),
});
export type ComputerObserveInput = z.infer<typeof observeInputSchema>;

const INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    listWindows: {
      type: "boolean",
      description:
        "If true, also include a read-only informational list of open top-level windows with titles, process names and bounds (including minimized windows). Does not target or switch windows.",
    },
    region: {
      type: "object",
      description:
        "Optional normalized 0-1000 rectangle relative to the display; crops and magnifies the screenshot for reading details. Does not change ComputerAct coordinates (always latest full-display pixels).",
      properties: {
        x: { type: "number", minimum: 0, maximum: COMPUTER_NORMALIZED_COORDINATE_MAX },
        y: { type: "number", minimum: 0, maximum: COMPUTER_NORMALIZED_COORDINATE_MAX },
        width: { type: "number", minimum: 1, maximum: COMPUTER_NORMALIZED_COORDINATE_MAX },
        height: { type: "number", minimum: 1, maximum: COMPUTER_NORMALIZED_COORDINATE_MAX },
      },
      required: ["x", "y", "width", "height"],
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

function commandFor(
  input: unknown,
):
  | { readonly ok: true; readonly command: ComputerExecuteCommand }
  | { readonly ok: false; readonly failure: ToolHandlerFailure } {
  const parsed = observeInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      failure: invalidComputerInput(
        `ComputerObserve 参数无效：${formatValidationError(parsed.error)}`,
      ),
    };
  }
  return {
    ok: true,
    command: {
      method: "observe",
      ...(parsed.data.listWindows === undefined ? {} : { listWindows: parsed.data.listWindows }),
      ...(parsed.data.region === undefined ? {} : { region: parsed.data.region }),
    },
  };
}

export function createComputerObserveTool(
  port: ComputerExecutionPort,
): ToolEntry<ComputerObserveInput, ComputerToolOutput> {
  return defineTool<ComputerObserveInput, ComputerToolOutput>({
    id: COMPUTER_OBSERVE_TOOL_ID,
    metadata: {
      name: COMPUTER_OBSERVE_TOOL_NAME,
      description: COMPUTER_OBSERVE_DESCRIPTION,
      readOnly: true,
      destructive: false,
      concurrentSafe: false,
      sideEffectScope: "none",
      timeoutMs: COMPUTER_TOOL_TIMEOUT_MS,
    },
    inputSchema: INPUT_SCHEMA,
    validateInput: (input) => {
      const prepared = commandFor(input);
      return prepared.ok ? undefined : prepared.failure;
    },
    handler: async (input, context) => {
      const prepared = commandFor(input);
      if (!prepared.ok) return prepared.failure;
      return executeComputerTool({ port, command: prepared.command, context });
    },
    failureOf: computerToolFailure,
    formatModelContent: computerModelContent,
  });
}
