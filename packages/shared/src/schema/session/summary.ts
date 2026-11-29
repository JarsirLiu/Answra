import { z } from "zod";

/** 会话所属产品面；历史列表按 scope 隔离，不靠 conversationId 前缀猜场景。 */
export const conversationSessionScopeSchema = z.enum([
  "coding",
  "conversation",
  "answer",
  "interview",
]);

/** 可跨 IPC 的会话摘要；不包含消息正文、工具输出或摘要检查点。 */
export const conversationSessionSummarySchema = z.strictObject({
  conversationId: z.string(),
  scope: conversationSessionScopeSchema,
  /**
   * 会话子模式（当前仅面试使用：rehearsal / assist / intake）。
   * 故意用字符串而不是枚举：新增模式只改代码，不触发数据库迁移。
   */
  mode: z.string().optional(),
  title: z.string(),
  messageCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  workspaceRoot: z.string().optional(),
});

export const conversationSessionPageSchema = z.strictObject({
  items: z.array(conversationSessionSummarySchema),
  nextCursor: z.string().optional(),
});

export type ConversationSessionScope = z.infer<typeof conversationSessionScopeSchema>;
export type ConversationSessionSummary = z.infer<typeof conversationSessionSummarySchema>;
export type ConversationSessionPage = z.infer<typeof conversationSessionPageSchema>;
