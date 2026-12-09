/** 阶段顺序的唯一执行器：只按数组顺序运行并串起请求、证据与水印，不解释任何阶段语义。 */
import type { ContextModelRequest } from "../budget";
import type {
  ContextConvergenceInput,
  ContextConvergenceStage,
  ContextStageEvidence,
} from "./contract";

export interface ContextConvergenceResult {
  readonly request: ContextModelRequest;
  readonly evidence: readonly ContextStageEvidence[];
  readonly watermark: readonly string[];
}

export class ContextConvergencePipeline {
  private readonly stages: readonly ContextConvergenceStage[];

  constructor(stages: readonly ContextConvergenceStage[]) {
    this.stages = stages;
  }

  async run(input: ContextConvergenceInput): Promise<ContextConvergenceResult> {
    let request = input.request;
    let watermark = input.watermark;
    const evidence: ContextStageEvidence[] = [];
    for (const stage of this.stages) {
      const result = await stage.run({ ...input, request, watermark, applied: evidence });
      request = result.request;
      if (result.watermark !== undefined) watermark = result.watermark;
      evidence.push(result.evidence);
    }
    return { request, evidence, watermark };
  }
}
