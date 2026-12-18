/** 计算机工具聚合入口：组合根只从这里取三个工具条目。 */
import type { ToolEntry } from "../../core/tool/contracts";
import type { ComputerExecutionPort } from "../ports/computerExecutionPort";
import { type ComputerActInput, createComputerActTool } from "./act";
import { type ComputerAppInput, createComputerAppTool } from "./app";
import { type ComputerGuideInput, createComputerGuideTool } from "./guide";
import { type ComputerObserveInput, createComputerObserveTool } from "./observe";
import type { ComputerToolOutput } from "./runtime";

export type { ComputerActInput } from "./act";
export type { ComputerAppInput } from "./app";
export {
  describeComputerCommand,
  formatComputerFailure,
  formatComputerObservation,
} from "./format";
export type { ComputerGuideInput } from "./guide";
export type { ComputerObserveInput } from "./observe";
export {
  COMPUTER_TOOL_TIMEOUT_MS,
  type ComputerToolOutput,
  computerModelContent,
  computerToolFailure,
  executeComputerTool,
} from "./runtime";

export interface ComputerTools {
  readonly observe: ToolEntry<ComputerObserveInput, ComputerToolOutput>;
  readonly act: ToolEntry<ComputerActInput, ComputerToolOutput>;
  readonly app: ToolEntry<ComputerAppInput, ComputerToolOutput>;
  readonly guide: ToolEntry<ComputerGuideInput, ComputerToolOutput>;
}

export function createComputerTools(port: ComputerExecutionPort): ComputerTools {
  return {
    observe: createComputerObserveTool(port),
    act: createComputerActTool(port),
    app: createComputerAppTool(port),
    guide: createComputerGuideTool(port),
  };
}
