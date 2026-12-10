import { z } from "zod";
import { botSummarySchema } from "../bot";
import { conversationSnapshotSchema } from "../conversation";
import { sessionFrameSchema } from "../session/frame";
import { manualCompactionResultSchema, turnOutcomeSchema } from "../status";

/** 远程命令成功响应的运行时契约；controller 不得直接 cast 未校验的 value。 */
export const remoteSendResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    queueId: z.string(),
    status: z.literal("started"),
    position: z.literal(0),
    turnId: z.string(),
    snapshot: conversationSnapshotSchema,
  }),
  z.strictObject({
    queueId: z.string(),
    status: z.literal("queued"),
    position: z.number().int().nonnegative(),
  }),
  z.strictObject({
    status: z.literal("steered"),
    turnId: z.string(),
    messageId: z.string().optional(),
    position: z.literal(0),
  }),
]);

export const remoteQueueCompletionSchema = z.strictObject({
  queueId: z.string(),
  turnId: z.string().optional(),
  outcome: turnOutcomeSchema,
});

export const remoteQueueStartSchema = z.strictObject({
  queueId: z.string(),
  turnId: z.string(),
  snapshot: conversationSnapshotSchema,
});

export const remoteFrameListSchema = z.array(sessionFrameSchema);
export const remoteBotListSchema = z.array(botSummarySchema);
export const remoteModelListSchema = z.array(z.string());

/** 手动压缩的显式结果；复用共享 schema，避免远程协议与 CLI/桌面双定义。 */
export const remoteManualCompactionResultSchema = manualCompactionResultSchema;

export const remoteCompactionResultSchema = z.strictObject({
  result: manualCompactionResultSchema,
  snapshot: conversationSnapshotSchema,
});

export type RemoteSendResult = z.infer<typeof remoteSendResultSchema>;
export type RemoteQueueCompletion = z.infer<typeof remoteQueueCompletionSchema>;
export type RemoteQueueStart = z.infer<typeof remoteQueueStartSchema>;
export type RemoteFrameList = z.infer<typeof remoteFrameListSchema>;
export type RemoteBotList = z.infer<typeof remoteBotListSchema>;
export type RemoteModelList = z.infer<typeof remoteModelListSchema>;
export type RemoteManualCompactionResult = z.infer<typeof remoteManualCompactionResultSchema>;
export type RemoteCompactionResult = z.infer<typeof remoteCompactionResultSchema>;
