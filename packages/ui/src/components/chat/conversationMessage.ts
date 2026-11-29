import type { ConversationMessage, ReplyBarActivity } from "@answra/shared";

/**
 * 前端唯一可渲染的 AI 消息模型：对话、面试、回复详情都消费这一份结构。
 * 投影只在这里补渲染态（思维链/活动卡片），不改变持久化消息契约。
 */
export interface ConversationViewMessage {
  id: string;
  role: ConversationMessage["role"];
  text: string;
  status: ConversationMessage["status"];
  /**
   * 仅投影用：条目的 Turn 归属，供 `turn-end` 定位本 Turn 的最后一条消息。
   * 不参与渲染，也不来自模型消息契约本身。
   */
  turnId?: string;
  /** 由模型流事件投影出的思考状态；不从消息正文或 status 推导。 */
  thinking?: boolean;
  /** Agent 已接受活动 run，但尚未发出具体流活动事件。 */
  waitingForStream?: boolean;
  reasoning?: string;
  parts?: ConversationMessage["parts"];
  images?: ConversationMessage["images"];
  activities?: readonly ReplyBarActivity[];
  /** 该条 assistant 消息那一轮的失败原因；归属消息，不随会话尾注漂移。 */
  errorText?: string;
}

/** Content fingerprint for scroll following: text lengths plus every tool lifecycle state. */
export function partsContentKey(parts: ConversationViewMessage["parts"]): string {
  if (!parts) return "";
  return parts
    .map((part) =>
      part.kind === "tool"
        ? `${part.toolCallId}:${part.state}`
        : `${part.kind}:${part.text.length}`,
    )
    .join(",");
}

/** 一次模型调用重试的渲染态；同一条消息内原地更新，不新增消息。 */
export interface ConversationRetry {
  kind: "rate-limit" | "server-error" | "network-error";
  attempt: number;
  maxRetries: number;
  /** 本次失败与下一次请求之间的等待时长；旧快照或测试构造可能缺省。 */
  delayMs?: number;
  statusCode?: number;
  /** 来自失败 run 终态；保留 Wi-Fi 记录，但不再表示正在等待。 */
  finished?: boolean;
}
