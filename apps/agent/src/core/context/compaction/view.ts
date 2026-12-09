/** 摘要压缩的唯一输入视图：消息带条目区间，token 与清理水印来自同一次最终请求准备。 */
import type { SequencedContextMessage } from "../../transcript/contextMessage";

export interface CompactionView {
  /** 带首末条目 `seq` 的完整 transcript；切分与保留用户消息都基于它。 */
  readonly messages: readonly SequencedContextMessage[];
  /** 当前仍在流式写入的 assistant 消息；必须整条留在尾段。 */
  readonly activeMessageId?: string;
  /** 清理后的最终模型请求 token，用于触发判断。 */
  readonly finalRequestTokens: number;
  /** 最终模型请求已清理的 toolCallId；摘要渲染必须应用同一集合。 */
  readonly prunedToolCallIds: ReadonlySet<string>;
}
