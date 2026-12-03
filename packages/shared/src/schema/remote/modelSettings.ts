import { z } from "zod";

/** 远程可传输的模型设置只包含非 secret 字段；API key 永远留在 host。 */
export const remoteModelSourceSchema = z.enum(["local", "cloud"]);

export const remoteLocalModelInputSchema = z.strictObject({
  baseUrl: z.string(),
  chatModel: z.string(),
  answerModel: z.string().optional(),
});

export const remoteModelSettingsViewSchema = z.strictObject({
  source: remoteModelSourceSchema,
  baseUrl: z.string(),
  chatModel: z.string(),
  answerModel: z.string().optional(),
  configured: z.boolean(),
});

/** 已保存配置的摘要：只用于厂商列表与切换，不含 Key。 */
export const remoteSavedModelSummarySchema = z.strictObject({
  providerId: z.string(),
  baseUrl: z.string(),
  model: z.string(),
});

/** 切换目标：身份由厂商与端点确定，不提交 Key。 */
export const remoteSavedModelTargetSchema = z.strictObject({
  providerId: z.string(),
  baseUrl: z.string(),
});

/**
 * 厂商列表：当前项单独给出，避免把 `providerId` 塞进设置视图而破坏旧 controller
 * 对 `remoteModelSettingsViewSchema` 的严格解析。
 */
export const remoteSavedModelListSchema = z.strictObject({
  current: remoteSavedModelSummarySchema.optional(),
  saved: z.array(remoteSavedModelSummarySchema),
});

export const remoteModelEndpointSchema = z.strictObject({
  baseUrl: z.string(),
  model: z.string(),
  auth: z.enum(["cloud", "local"]).optional(),
});

export const remoteModelConfigSchema = z.strictObject({
  chat: remoteModelEndpointSchema,
  answer: remoteModelEndpointSchema,
});

export type RemoteModelSource = z.infer<typeof remoteModelSourceSchema>;
export type RemoteLocalModelInput = z.infer<typeof remoteLocalModelInputSchema>;
export type RemoteModelSettingsView = z.infer<typeof remoteModelSettingsViewSchema>;
export type RemoteSavedModelSummary = z.infer<typeof remoteSavedModelSummarySchema>;
export type RemoteSavedModelTarget = z.infer<typeof remoteSavedModelTargetSchema>;
export type RemoteSavedModelList = z.infer<typeof remoteSavedModelListSchema>;
export type RemoteModelConfig = z.infer<typeof remoteModelConfigSchema>;
