/**
 * 输入收件箱契约：已接纳、尚未投递的用户输入。
 *
 * pending 不是 transcript 消息；投递时写 `user` 条目并删除对应行。
 * `steer` 属于当前活动 Turn，在下一个 step 前插入；`queue` 等当前 Turn
 * 收口后作为新 Turn 启动。两者共享同一张收件箱，但由不同消费者取件。
 */
import { z } from "zod";
import { conversationImageSchema } from "../conversation";

/** 投递语义：Turn 内插入 vs Turn 边界排队。 */
export const sessionInputDeliverySchema = z.enum(["steer", "queue"]);
export type SessionInputDelivery = z.infer<typeof sessionInputDeliverySchema>;

const pendingInputBaseSchema = z.strictObject({
  /** 消息 id；投递后成为 `user` 条目的 `itemId`。 */
  inputId: z.string().min(1),
  sessionId: z.string().min(1),
  delivery: sessionInputDeliverySchema,
  /** steer 时是当前活动 Turn；queue 时必须缺省。 */
  turnId: z.string().min(1).optional(),
  text: z.string(),
  images: z.array(conversationImageSchema),
  createdAt: z.string(),
});

function refineDelivery(
  value: {
    delivery: SessionInputDelivery;
    turnId?: string;
  },
  context: z.RefinementCtx,
): void {
  if (value.delivery === "steer" && value.turnId === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["turnId"],
      message: "steer 输入必须携带活动 Turn",
    });
  }
  if (value.delivery === "queue" && value.turnId !== undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["turnId"],
      message: "queue 输入不属于任何 Turn",
    });
  }
}

/** 接纳时的输入；`seq` 由存储层在同一事务内分配。 */
export const pendingInputDraftSchema = pendingInputBaseSchema.superRefine(refineDelivery);
export type PendingInputDraft = z.infer<typeof pendingInputDraftSchema>;

/** 收件箱中的一条待投递输入；`seq` 是接纳顺序，也是唯一的 FIFO 依据。 */
export const pendingInputSchema = pendingInputBaseSchema
  .extend({ seq: z.number().int().positive() })
  .superRefine(refineDelivery);
export type PendingInput = z.infer<typeof pendingInputSchema>;
