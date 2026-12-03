/** 输入收件箱的只读规则：投递语义与消息转换；不读写存储、不写 transcript。 */
import type { ConversationMessage } from "@answra/shared";
import type { PendingInput } from "@answra/shared/schema";
import { createUserMessage } from "../transcript/message";

/** 待投递输入投递后应成为的 user 消息；`inputId` 就是消息 id。 */
export function pendingInputMessage(input: PendingInput): ConversationMessage {
  return createUserMessage(input.inputId, input);
}

/** 该输入是否属于指定活动 Turn 的 steer。 */
export function isSteerOf(input: PendingInput, turnId: string): boolean {
  return input.delivery === "steer" && input.turnId === turnId;
}

/** 该输入是否是 Turn 边界 queue 的候选。 */
export function isQueueCandidate(input: PendingInput): boolean {
  return input.delivery === "queue";
}
