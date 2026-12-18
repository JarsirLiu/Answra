/** computer.observe：只读完整屏幕观察与最新整屏截图。 */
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
  region: computerObservationRegionSchema.optional(),
});
export type ComputerObserveInput = z.infer<typeof observeInputSchema>;

const INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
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
