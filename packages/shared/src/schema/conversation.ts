import { z } from "zod";
import {
  agentMessageStateSchema,
  agentPartStateSchema,
  agentToolCallStateSchema,
  contextCompactionBoundarySchema,
  contextCompactionSchema,
  contextPruningSchema,
  contextUsageSchema,
} from "./status";

/** Conversation transcript messages and snapshots; event facts live in events.ts. */
/** 用户消息内联的图片；适配器与条目共用同一形状，外置需要另立契约。 */
export const conversationImageSchema = z.strictObject({
  name: z.string(),
  dataUrl: z.string(),
});
const textPartSchema = z.strictObject({
  id: z.string(),
  kind: z.literal("text"),
  text: z.string(),
  state: agentPartStateSchema,
});
const reasoningPartSchema = z.strictObject({
  id: z.string(),
  kind: z.literal("reasoning"),
  text: z.string(),
  state: agentPartStateSchema,
});
const toolPartSchema = z.strictObject({
  id: z.string(),
  kind: z.literal("tool"),
  toolCallId: z.string(),
  toolName: z.string(),
  title: z.string().optional(),
  state: agentToolCallStateSchema,
  input: z.unknown().optional(),
  inputText: z.string().optional(),
  output: z.unknown().optional(),
  errorText: z.string().optional(),
  /** 工具执行耗时；来自 tool-execution-finished 或 tool-result 条目，旧会话可能没有。 */
  durationMs: z.number().nonnegative().optional(),
});
export const conversationMessagePartSchema = z.discriminatedUnion("kind", [
  textPartSchema,
  reasoningPartSchema,
  toolPartSchema,
]);
/** 单次交接任务正文上限；存储边界、策略层与 UI 共用同一数值。 */
export const MAX_HANDOFF_TASK_CHARS = 32_000;

/**
 * 交接失败原因。判定层（策略与 ACL）只产出码，用户文案由边界层映射，
 * 调用方按码分支，不匹配字符串。
 */
export type HandoffErrorCode =
  | "handoff-target-invalid"
  | "handoff-self"
  | "handoff-target-invisible"
  | "handoff-target-not-participant"
  | "handoff-task-invalid"
  | "handoff-source-not-active";

/** Who a message is addressed to; user-visible messages omit the bot audience. */
export const messageAudienceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user") }),
  z.strictObject({ kind: z.literal("bot"), agentId: z.string() }),
]);
export const conversationMessageSchema = z
  .strictObject({
    id: z.string(),
    role: z.enum(["user", "assistant"]),
    /** Bot that authored the message; absent for user messages and legacy messages. */
    authorAgentId: z.string().optional(),
    /** Addressee of the message; absent means user-visible (legacy transcript shape). */
    audience: messageAudienceSchema.optional(),
    text: z.string(),
    images: z.array(conversationImageSchema),
    status: agentMessageStateSchema,
    parts: z.array(conversationMessagePartSchema).optional(),
    reasoning: z.string().optional(),
    /**
     * 该条 assistant 消息所属 Turn 的失败原因；由 `turn-end.errorText` 归位。
     *
     * 错误归属到消息而不是会话级状态：失败提示只属于发起请求的那一轮，
     * 新消息或新一轮成功都不会把它带到别处。
     */
    errorText: z.string().optional(),
  })
  .superRefine((message, context) => {
    // Bot→Bot 交接是唯一会带 bot audience 的事实，形状在这里一次收紧。
    if (message.audience?.kind !== "bot") return;
    const fail = (text: string): void => {
      context.addIssue({ code: "custom", message: text });
    };
    if (message.role !== "assistant") fail("交接消息必须是 assistant");
    if (message.authorAgentId === undefined) fail("交接消息必须携带作者 Bot");
    if (message.status !== "complete") fail("交接消息写入即 complete");
    if ((message.parts?.length ?? 0) > 0) fail("交接消息不携带 parts");
    if (message.images.length > 0) fail("交接消息不携带图片");
    if (!message.text.trim()) fail("交接消息正文不能为空");
    if (message.text.length > MAX_HANDOFF_TASK_CHARS) fail("交接消息正文过长");
  });

const conversationBotSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  role: z.string(),
});
export const conversationSnapshotSchema = z.strictObject({
  conversationId: z.string(),
  /**
   * 已投影进该 snapshot 的最后一条 durable 事实 `seq`；客户端从这里继续读帧。
   *
   * 属于运行期游标，不持久化，恢复时由条目末尾重新 seed。
   */
  lastSeq: z.number().int().nonnegative(),
  messages: z.array(conversationMessageSchema),
  /** 当前活动 Turn；取消按它定位，不按消息。 */
  activeTurnId: z.string().optional(),
  /** 当前正在流式写入的 assistant 消息；渲染与滚动按它定位。 */
  activeMessageId: z.string().optional(),
  /** Bot that currently owns the conversation; absent for single-Agent conversations. */
  activeAgentId: z.string().optional(),
  /** Bots allowed to participate in this conversation. */
  participantAgentIds: z.array(z.string()).optional(),
  /** Display identity for the participants; UI uses it for author and current-Bot labels. */
  bots: z.array(conversationBotSchema).optional(),
  /** 最近一次上下文摘要压缩状态；缺省表示从未压缩或尚未触发。 */
  contextCompaction: contextCompactionSchema.optional(),
  /** 已成功摘要的边界；可随 snapshot 回放，携带摘要正文供边界展开。 */
  contextCompactionBoundaries: z.array(contextCompactionBoundarySchema).optional(),
  /** 最近一次模型请求的上下文占用与阈值；缺省表示尚未准备过请求。 */
  contextUsage: contextUsageSchema.optional(),
  /** 最近一次实际应用的旧工具结果清理；缺省表示最近一次请求未清理。 */
  contextPruning: contextPruningSchema.optional(),
});

/** One persisted content event; seq is per run and revision is per session. */
export type MessageAudience = z.infer<typeof messageAudienceSchema>;
export type ConversationBot = z.infer<typeof conversationBotSchema>;
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;
export type ConversationMessagePart = z.infer<typeof conversationMessagePartSchema>;
export type ConversationSnapshot = z.infer<typeof conversationSnapshotSchema>;

/** 交接消息的唯一判定：Bot 写给另一个 Bot 的 assistant 事实。 */
export function isHandoffMessage<T extends Pick<ConversationMessage, "role" | "audience">>(
  message: T,
): message is T & { role: "assistant"; audience: { kind: "bot"; agentId: string } } {
  return message.role === "assistant" && message.audience?.kind === "bot";
}
