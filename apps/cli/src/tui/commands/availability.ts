/** 命令入口作用域与能力预检：唯一谓词；不判断运行状态，也不调用 handler。 */
import type { RemoteCapability } from "@answra/shared/schema";
import type { TuiTargetKind } from "../targets/target";
import type { TuiCommandAvailability } from "./catalog";

/** 作用域拒绝：命令只允许在另一类目标执行。 */
export function availabilityDenial(
  availability: TuiCommandAvailability,
  targetKind: TuiTargetKind,
): string | undefined {
  if (availability === "any") return undefined;
  if (availability === "local" && targetKind === "remote") {
    return "该命令只作用于本机；请先运行 /disconnect 回到本机。";
  }
  if (availability === "remote" && targetKind === "local") {
    return "当前没有连接远程 host。";
  }
  return undefined;
}

/** 能力拒绝：host 未声明该能力时保持入口关闭，不把缺失能力解释成空结果。 */
export function capabilityDenial(
  requires: RemoteCapability | undefined,
  capabilities: ReadonlySet<RemoteCapability>,
): string | undefined {
  if (requires === undefined || capabilities.has(requires)) return undefined;
  return `当前目标不支持该命令（缺少 ${requires} 能力）。`;
}
