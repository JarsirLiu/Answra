/** computer.guide：只在屏幕上显示结构化标注，不执行任何桌面输入。 */
import {
  COMPUTER_COORDINATE_MAX,
  COMPUTER_GUIDE_MAX_ELEMENTS,
  COMPUTER_GUIDE_MAX_PATH_POINTS,
  COMPUTER_GUIDE_TEXT_MAX_CHARS,
  COMPUTER_GUIDE_TTL_MAX_MS,
  COMPUTER_OPAQUE_ID_MAX_CHARS,
  COMPUTER_OPAQUE_ID_PATTERN,
  type ComputerExecuteCommand,
  computerExecuteCommandSchema,
} from "@answra/shared/schema";
import type { JSONSchema7 } from "ai";
import { defineTool, type ToolEntry, type ToolHandlerFailure } from "../../core/tool/contracts";
import { COMPUTER_GUIDE_TOOL_ID } from "../../core/tool/ids";
import { COMPUTER_GUIDE_TOOL_NAME } from "../../core/tool/names";
import type { ComputerExecutionPort } from "../ports/computerExecutionPort";
import {
  COMPUTER_SERIAL_AND_TIMING_GUIDANCE,
  COMPUTER_UNTRUSTED_SCREEN_GUIDANCE,
} from "./descriptions";
import {
  COMPUTER_TOOL_TIMEOUT_MS,
  type ComputerToolOutput,
  executeComputerTool,
  formatValidationError,
  invalidComputerInput,
} from "./runtime";

export type ComputerGuideInput = Extract<ComputerExecuteCommand, { method: "guide" }>;
const pixelDescription =
  "Screenshot pixel coordinate from the latest full-display screenshot. Use the pixel value directly; do not convert to 0-1000.";
const point: JSONSchema7 = {
  type: "object",
  properties: {
    x: {
      type: "number",
      minimum: 0,
      maximum: COMPUTER_COORDINATE_MAX,
      description: pixelDescription,
    },
    y: {
      type: "number",
      minimum: 0,
      maximum: COMPUTER_COORDINATE_MAX,
      description: pixelDescription,
    },
  },
  required: ["x", "y"],
  additionalProperties: false,
};
const colorProperty = { type: "string", enum: ["amber", "blue", "red"] } satisfies JSONSchema7;
const coordinateProperties = {
  x: {
    type: "number",
    minimum: 0,
    maximum: COMPUTER_COORDINATE_MAX,
    description: pixelDescription,
  },
  y: {
    type: "number",
    minimum: 0,
    maximum: COMPUTER_COORDINATE_MAX,
    description: pixelDescription,
  },
} satisfies Record<string, JSONSchema7>;
const element = {
  oneOf: [
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "circle" },
        color: colorProperty,
        ...coordinateProperties,
        radius: { type: "number", exclusiveMinimum: 0, maximum: 250 },
      },
      required: ["kind", "x", "y", "radius"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "rect" },
        color: colorProperty,
        ...coordinateProperties,
        width: { type: "number", exclusiveMinimum: 0, maximum: COMPUTER_COORDINATE_MAX },
        height: { type: "number", exclusiveMinimum: 0, maximum: COMPUTER_COORDINATE_MAX },
      },
      required: ["kind", "x", "y", "width", "height"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "arrow" },
        color: colorProperty,
        from: point,
        to: point,
      },
      required: ["kind", "from", "to"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "path" },
        color: colorProperty,
        points: {
          type: "array",
          minItems: 2,
          maxItems: COMPUTER_GUIDE_MAX_PATH_POINTS,
          items: point,
        },
      },
      required: ["kind", "points"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "label" },
        color: colorProperty,
        ...coordinateProperties,
        text: { type: "string", minLength: 1, maxLength: COMPUTER_GUIDE_TEXT_MAX_CHARS },
      },
      required: ["kind", "x", "y", "text"],
      additionalProperties: false,
    },
  ],
} satisfies JSONSchema7;
const inputSchema: JSONSchema7 = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["guide"] },
    displayId: {
      type: "string",
      minLength: 1,
      maxLength: COMPUTER_OPAQUE_ID_MAX_CHARS,
      pattern: COMPUTER_OPAQUE_ID_PATTERN,
    },
    coordinateSpace: {
      type: "string",
      const: "pixel",
      description: "Use screenshot pixel coordinates directly. Always set this to pixel.",
    },
    elements: { type: "array", maxItems: COMPUTER_GUIDE_MAX_ELEMENTS, items: element },
    ttlMs: { type: "integer", minimum: 1, maximum: COMPUTER_GUIDE_TTL_MAX_MS },
  },
  required: ["method", "displayId", "coordinateSpace", "elements"],
  additionalProperties: false,
};

function parse(
  input: unknown,
): { ok: true; command: ComputerGuideInput } | { ok: false; failure: ToolHandlerFailure } {
  const parsed = computerExecuteCommandSchema.safeParse(input);
  if (!parsed.success || parsed.data.method !== "guide")
    return {
      ok: false,
      failure: invalidComputerInput(
        `ComputerGuide 参数无效：${parsed.success ? "method 必须是 guide" : formatValidationError(parsed.error)}`,
      ),
    };
  return { ok: true, command: parsed.data };
}

export function createComputerGuideTool(
  port: ComputerExecutionPort,
): ToolEntry<ComputerGuideInput, ComputerToolOutput> {
  return defineTool<ComputerGuideInput, ComputerToolOutput>({
    id: COMPUTER_GUIDE_TOOL_ID,
    metadata: {
      name: COMPUTER_GUIDE_TOOL_NAME,
      description: `在当前显示器上按需显示屏幕标注。坐标直接使用最新整屏截图的像素值，0,0 是左上角，不要换算成 0-1000。可圈选、矩形高亮、画箭头、路径或短标签。只显示标注，不移动鼠标、不点击、不输入。传入空 elements 可立即清除。用户操作电脑后标注自动消失。\n${COMPUTER_SERIAL_AND_TIMING_GUIDANCE}\n${COMPUTER_UNTRUSTED_SCREEN_GUIDANCE}`,
      readOnly: false,
      destructive: false,
      concurrentSafe: false,
      sideEffectScope: "userInteraction",
      timeoutMs: COMPUTER_TOOL_TIMEOUT_MS,
    },
    inputSchema,
    validateInput: (input) => {
      const parsed = parse(input);
      return parsed.ok ? undefined : parsed.failure;
    },
    handler: async (input, context) => {
      const parsed = parse(input);
      if (!parsed.ok) return parsed.failure;
      return executeComputerTool({ port, command: parsed.command, context });
    },
  });
}
