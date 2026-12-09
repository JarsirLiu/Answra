/** 输入预算收敛的阶段契约：每个阶段只做一种收缩，按数组顺序组合，可单独停用或替换。 */
import type { CompactionReason, ContextCompactionTrigger } from "@answra/shared";
import type { ContextUsageAnchor } from "../../transcript/contextState";
import type { ContextModelRequest, ResolvedContextBudget } from "../budget";
import type { ContextCompactionOutcome } from "../compaction/compactor";

/** 阶段标识；既是日志键，也是阶段间依赖的唯一引用方式。 */
export type ContextStageId = "prune" | "compaction" | "trim";

/** 一次准备请求的命令性输入；阶段只读，不解释产品开关。 */
export interface ContextStageCommand {
  readonly trigger?: ContextCompactionTrigger;
  readonly reason?: CompactionReason;
  readonly operationId?: string;
  /** 手动压缩或 provider 超限恢复：跳过常规触发阈值。 */
  readonly force: boolean;
  /** 手动压缩与 provider 超限恢复可越过失败熔断。 */
  readonly bypassFailureBreaker: boolean;
  readonly instructions?: string;
}

/** 阶段执行所需的全部事实；不再由阶段自行读取 store 或预算。 */
export interface ContextStageInput {
  readonly conversationId: string;
  readonly request: ContextModelRequest;
  readonly budget: ResolvedContextBudget;
  readonly anchor: ContextUsageAnchor | undefined;
  readonly command: ContextStageCommand;
  /** 已完成阶段的证据；阶段间唯一耦合点，例如“压缩之后才强制清理”。 */
  readonly applied: readonly ContextStageEvidence[];
  /** 已清理工具结果水印；阶段只能推进，不能回退。 */
  readonly watermark: readonly string[];
  readonly getAccessToken: () => Promise<string>;
  /** 按最新 checkpoint 重建模型请求；只有会改变消息结构的阶段才调用。 */
  readonly rebuild: () => Promise<ContextModelRequest>;
  readonly measuredInputTokens: number | undefined;
  readonly signal?: AbortSignal;
}

/** 单个阶段的产出证据；驱动状态展示与后续阶段的判定，不做隐式约定。 */
export type ContextStageEvidence =
  | {
      readonly id: "prune";
      readonly applied: boolean;
      readonly savedTokens: number;
      readonly prunedCount: number;
      readonly prunedToolCallIds: readonly string[];
    }
  | {
      readonly id: "compaction";
      readonly applied: boolean;
      readonly outcome: ContextCompactionOutcome;
    }
  | {
      readonly id: "trim";
      readonly applied: boolean;
    };

export interface ContextStageResult {
  readonly request: ContextModelRequest;
  readonly evidence: ContextStageEvidence;
  /** 本阶段推进后的水印；缺省表示不变。 */
  readonly watermark?: readonly string[];
}

/** 管线入口：`applied` 由执行器维护，调用方只提供初始请求与水印。 */
export type ContextConvergenceInput = Omit<ContextStageInput, "applied">;

export interface ContextConvergenceStage {
  readonly id: ContextStageId;
  run(input: ContextStageInput): Promise<ContextStageResult>;
}
