/** computer.app：应用级动作，首期只支持启动应用。 */
import {
  COMPUTER_LAUNCH_ARG_MAX_CHARS,
  COMPUTER_LAUNCH_ARGS_MAX_COUNT,
  COMPUTER_LAUNCH_TARGET_MAX_CHARS,
  type ComputerExecuteCommand,
} from "@answra/shared/schema";
import type { JSONSchema7 } from "ai";
import { z } from "zod";
import { defineTool, type ToolEntry, type ToolHandlerFailure } from "../../core/tool/contracts";
import { COMPUTER_APP_TOOL_ID } from "../../core/tool/ids";
import { COMPUTER_APP_TOOL_NAME } from "../../core/tool/names";
import type { ComputerExecutionPort } from "../ports/computerExecutionPort";
import { COMPUTER_APP_DESCRIPTION } from "./descriptions";
import {
  COMPUTER_TOOL_TIMEOUT_MS,
  type ComputerToolOutput,
  computerModelContent,
  computerToolFailure,
  executeComputerTool,
  formatValidationError,
  invalidComputerInput,
} from "./runtime";

const appInputSchema = z.strictObject({
  target: z.string().min(1).max(COMPUTER_LAUNCH_TARGET_MAX_CHARS),
  args: z
    .array(z.string().max(COMPUTER_LAUNCH_ARG_MAX_CHARS))
    .max(COMPUTER_LAUNCH_ARGS_MAX_COUNT)
    .readonly()
    .optional(),
});
export type ComputerAppInput = z.infer<typeof appInputSchema>;

const INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    target: {
      type: "string",
      minLength: 1,
      maxLength: COMPUTER_LAUNCH_TARGET_MAX_CHARS,
      description: "Executable path or launch target of the application to start.",
    },
    args: {
      type: "array",
      maxItems: COMPUTER_LAUNCH_ARGS_MAX_COUNT,
      items: { type: "string", maxLength: COMPUTER_LAUNCH_ARG_MAX_CHARS },
      description: "Optional bounded command-line arguments passed to the application.",
    },
  },
  required: ["target"],
  additionalProperties: false,
};

function commandFor(
  input: unknown,
):
  | { readonly ok: true; readonly command: ComputerExecuteCommand }
  | { readonly ok: false; readonly failure: ToolHandlerFailure } {
  const parsed = appInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      failure: invalidComputerInput(`ComputerApp 参数无效：${formatValidationError(parsed.error)}`),
    };
  }
  return {
    ok: true,
    command: {
      method: "launch-app",
      target: parsed.data.target,
      ...(parsed.data.args === undefined ? {} : { args: parsed.data.args }),
    },
  };
}

export function createComputerAppTool(
  port: ComputerExecutionPort,
): ToolEntry<ComputerAppInput, ComputerToolOutput> {
  return defineTool<ComputerAppInput, ComputerToolOutput>({
    id: COMPUTER_APP_TOOL_ID,
    metadata: {
      name: COMPUTER_APP_TOOL_NAME,
      description: COMPUTER_APP_DESCRIPTION,
      readOnly: false,
      destructive: true,
      concurrentSafe: false,
      sideEffectScope: "process",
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
