/** computer.act：单次状态变更输入动作，或同一显示器上的有序短动作序列。 */
import {
  COMPUTER_COORDINATE_MAX,
  COMPUTER_KEY_CHORD_MAX_KEYS,
  COMPUTER_KEY_TOKEN_MAX_CHARS,
  COMPUTER_OPAQUE_ID_MAX_CHARS,
  COMPUTER_OPAQUE_ID_PATTERN,
  COMPUTER_SCROLL_DELTA_MAX,
  COMPUTER_SCROLL_DELTA_UNIT,
  COMPUTER_SCROLL_MODIFIER_MAX_COUNT,
  COMPUTER_SCROLL_MODIFIERS,
  COMPUTER_SEQUENCE_MAX_STEPS,
  COMPUTER_TEXT_MAX_CHARS,
  type ComputerExecuteCommand,
  computerExecuteCommandSchema,
} from "@answra/shared/schema";
import type { JSONSchema7 } from "ai";
import { defineTool, type ToolEntry, type ToolHandlerFailure } from "../../core/tool/contracts";
import { COMPUTER_ACT_TOOL_ID } from "../../core/tool/ids";
import { COMPUTER_ACT_TOOL_NAME } from "../../core/tool/names";
import type { ComputerExecutionPort } from "../ports/computerExecutionPort";
import { COMPUTER_ACT_DESCRIPTION } from "./descriptions";
import {
  COMPUTER_TOOL_TIMEOUT_MS,
  type ComputerToolOutput,
  computerModelContent,
  computerToolFailure,
  executeComputerTool,
  formatValidationError,
  invalidComputerInput,
} from "./runtime";

type NonActCommand = Extract<
  ComputerExecuteCommand,
  { method: "observe" | "launch-app" | "guide" }
>;
export type ComputerActInput = Exclude<ComputerExecuteCommand, NonActCommand>;

const coordinatesProperty = {
  x: {
    type: "number",
    minimum: 0,
    maximum: COMPUTER_COORDINATE_MAX,
    description:
      "Screenshot pixel X from the latest full-display screenshot. 0 is the left edge. Do not normalize or divide by 1000.",
  },
  y: {
    type: "number",
    minimum: 0,
    maximum: COMPUTER_COORDINATE_MAX,
    description:
      "Screenshot pixel Y from the latest full-display screenshot. 0 is the top edge. Do not normalize or divide by 1000.",
  },
} satisfies Record<string, JSONSchema7>;

const actionFields = {
  ...coordinatesProperty,
  button: {
    type: "string",
    enum: ["left", "right", "middle"],
    description: "Click button; defaults to left.",
  },
  count: {
    type: "integer",
    enum: [1, 2],
    description: "Number of clicks; 1 is a single click, 2 is a double click.",
  },
  deltaX: {
    type: "integer",
    multipleOf: COMPUTER_SCROLL_DELTA_UNIT,
    minimum: -COMPUTER_SCROLL_DELTA_MAX,
    maximum: COMPUTER_SCROLL_DELTA_MAX,
    description:
      "Horizontal wheel delta in WHEEL_DELTA units (120 = one notch; must be a multiple of 120); positive scrolls right.",
  },
  deltaY: {
    type: "integer",
    multipleOf: COMPUTER_SCROLL_DELTA_UNIT,
    minimum: -COMPUTER_SCROLL_DELTA_MAX,
    maximum: COMPUTER_SCROLL_DELTA_MAX,
    description:
      "Vertical wheel delta in WHEEL_DELTA units (120 = one notch; must be a multiple of 120); positive scrolls down, negative scrolls up.",
  },
  modifiers: {
    type: "array",
    minItems: 1,
    maxItems: COMPUTER_SCROLL_MODIFIER_MAX_COUNT,
    uniqueItems: true,
    items: { type: "string", enum: [...COMPUTER_SCROLL_MODIFIERS] },
    description:
      'Optional modifier keys held during a scroll (scroll only), e.g. ["ctrl"] for Ctrl+wheel zoom; up to 4 unique values.',
  },
  text: {
    type: "string",
    minLength: 1,
    maxLength: COMPUTER_TEXT_MAX_CHARS,
    description: "Literal text to type into the focused control.",
  },
  keys: {
    type: "array",
    minItems: 1,
    maxItems: COMPUTER_KEY_CHORD_MAX_KEYS,
    items: {
      type: "string",
      minLength: 1,
      maxLength: COMPUTER_KEY_TOKEN_MAX_CHARS,
      pattern: "^[A-Za-z0-9+_-]+$",
    },
    description:
      'Key chord tokens pressed together, e.g. ["ctrl", "c"] or ["enter"]. Up to 4 keys.',
  },
} satisfies Record<string, JSONSchema7>;

const ACTION_STEP_SCHEMA: JSONSchema7 = {
  type: "object",
  description: "One action step. Provide method and only that method's fields.",
  properties: {
    method: {
      type: "string",
      enum: ["move", "click", "scroll", "type", "key"],
    },
    ...actionFields,
  },
  anyOf: [
    {
      properties: { method: { enum: ["move"] } },
      required: ["method", "x", "y"],
    },
    {
      properties: { method: { enum: ["click"] } },
      required: ["method", "x", "y"],
    },
    {
      properties: { method: { enum: ["scroll"] } },
      required: ["method", "deltaY"],
    },
    {
      properties: { method: { enum: ["type"] } },
      required: ["method", "text"],
    },
    {
      properties: { method: { enum: ["key"] } },
      required: ["method", "keys"],
    },
  ],
  additionalProperties: false,
};

const INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  description:
    "Exactly one desktop input action, or a sequence of up to 8 actions on the same display. Provide method and only that method's fields.",
  properties: {
    method: {
      type: "string",
      enum: ["move", "click", "scroll", "type", "key", "sequence"],
      description:
        "The single action to perform, or sequence to run an ordered list of steps on the same display.",
    },
    displayId: {
      type: "string",
      minLength: 1,
      maxLength: COMPUTER_OPAQUE_ID_MAX_CHARS,
      pattern: COMPUTER_OPAQUE_ID_PATTERN,
      description:
        "Opaque display id from the latest observation's display.id; every input action and sequence binds only to this display.",
    },
    coordinateSpace: {
      type: "string",
      const: "pixel",
      description: "Use screenshot pixel coordinates directly. Always set this to pixel.",
    },
    ...actionFields,
    steps: {
      type: "array",
      minItems: 1,
      maxItems: COMPUTER_SEQUENCE_MAX_STEPS,
      items: ACTION_STEP_SCHEMA,
      description:
        "Ordered steps for method=sequence, all sharing the same displayId. Stops at the first failure and returns one final completion observation plus per-step timing.",
    },
  },
  anyOf: [
    {
      properties: { method: { enum: ["move"] } },
      required: ["method", "displayId", "coordinateSpace", "x", "y"],
    },
    {
      properties: { method: { enum: ["click"] } },
      required: ["method", "displayId", "coordinateSpace", "x", "y"],
    },
    {
      properties: { method: { enum: ["scroll"] } },
      required: ["method", "displayId", "coordinateSpace", "deltaY"],
    },
    {
      properties: { method: { enum: ["type"] } },
      required: ["method", "displayId", "coordinateSpace", "text"],
    },
    {
      properties: { method: { enum: ["key"] } },
      required: ["method", "displayId", "coordinateSpace", "keys"],
    },
    {
      properties: { method: { enum: ["sequence"] } },
      required: ["method", "displayId", "coordinateSpace", "steps"],
    },
  ],
  additionalProperties: false,
};

function commandFor(
  input: unknown,
):
  | { readonly ok: true; readonly command: ComputerActInput }
  | { readonly ok: false; readonly failure: ToolHandlerFailure } {
  const parsed = computerExecuteCommandSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      failure: invalidComputerInput(`ComputerAct 参数无效：${formatValidationError(parsed.error)}`),
    };
  }
  if (
    parsed.data.method === "observe" ||
    parsed.data.method === "launch-app" ||
    parsed.data.method === "guide"
  ) {
    return {
      ok: false,
      failure: invalidComputerInput(
        `ComputerAct 不支持动作 ${parsed.data.method}；观察请用 ComputerObserve，启动应用请用 ComputerApp，屏幕标注请用 ComputerGuide`,
      ),
    };
  }
  if (parsed.data.method === "scroll" && !scrollPositionPaired(parsed.data)) {
    return {
      ok: false,
      failure: invalidComputerInput("ComputerAct scroll 的 x 与 y 必须同时提供或同时省略"),
    };
  }
  if (parsed.data.method === "sequence") {
    for (const step of parsed.data.steps) {
      if (step.method === "scroll" && !scrollPositionPaired(step)) {
        return {
          ok: false,
          failure: invalidComputerInput(
            "ComputerAct sequence 中每个 scroll 步骤的 x 与 y 必须同时提供或同时省略",
          ),
        };
      }
    }
  }
  return { ok: true, command: parsed.data };
}

function scrollPositionPaired(step: { readonly x?: number; readonly y?: number }): boolean {
  return (step.x === undefined) === (step.y === undefined);
}

export function createComputerActTool(
  port: ComputerExecutionPort,
): ToolEntry<ComputerActInput, ComputerToolOutput> {
  return defineTool<ComputerActInput, ComputerToolOutput>({
    id: COMPUTER_ACT_TOOL_ID,
    metadata: {
      name: COMPUTER_ACT_TOOL_NAME,
      description: COMPUTER_ACT_DESCRIPTION,
      readOnly: false,
      destructive: true,
      concurrentSafe: false,
      sideEffectScope: "userInteraction",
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
