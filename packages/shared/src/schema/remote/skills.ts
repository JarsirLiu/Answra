import { z } from "zod";

/** skill 来源；只是展示标签，不参与加载或执行决策。 */
export const remoteSkillSourceSchema = z.enum(["builtin", "user", "workspace"]);

/** 远端 skill 目录条目：只读展示，不携带正文与工具执行语义。 */
export const remoteSkillSummarySchema = z.strictObject({
  name: z.string(),
  description: z.string(),
  source: remoteSkillSourceSchema,
  directory: z.string(),
});

export const remoteSkillListSchema = z.array(remoteSkillSummarySchema);

export type RemoteSkillSource = z.infer<typeof remoteSkillSourceSchema>;
export type RemoteSkillSummary = z.infer<typeof remoteSkillSummarySchema>;
