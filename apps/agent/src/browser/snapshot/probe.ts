/**
 * 只读页面探测的原始输出契约。
 *
 * desktop 在页面上下文执行唯一只读脚本后原样回传，agent 在此边界校验一次：
 * 收不窄就 fail-closed，不猜字段、不补默认值。URL 不在探测结果里，
 * 由宿主从 webContents 读取后单独传入，避免信任页面自报地址。
 */
import { z } from "zod";

export const browserPageProbeElementSchema = z.strictObject({
  tag: z.string().min(1).max(32),
  role: z.string().min(1).max(64).optional(),
  label: z.string().optional(),
});

export const browserPageProbeSchema = z.strictObject({
  title: z.string(),
  text: z.string(),
  elements: z.array(browserPageProbeElementSchema),
});

export type BrowserPageProbeElement = z.infer<typeof browserPageProbeElementSchema>;
export type BrowserPageProbe = z.infer<typeof browserPageProbeSchema>;
