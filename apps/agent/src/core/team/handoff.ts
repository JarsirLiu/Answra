/** 交接任务的纯策略：归一化、校验与稳定错误码；不持有目录、store 或模型。 */
import { type HandoffErrorCode, MAX_HANDOFF_TASK_CHARS } from "@answra/shared";

export type { HandoffErrorCode };
export { MAX_HANDOFF_TASK_CHARS };

/** 策略层能判定的失败原因；ACL 与存储边界另有自己的码。 */
export type HandoffDecisionCode = Extract<
  HandoffErrorCode,
  "handoff-target-invalid" | "handoff-self" | "handoff-task-invalid"
>;

export type HandoffDecision =
  | { ok: true; toAgentId: string; task: string }
  | { ok: false; code: HandoffDecisionCode };

const HANDOFF_ERROR_TEXT: Record<HandoffDecisionCode, string> = {
  "handoff-target-invalid": "交接目标不能为空",
  "handoff-self": "交接目标不能是当前 Bot",
  "handoff-task-invalid": "交接内容无效或过长",
};

/** 任务正文校验；存储边界仍调用它作为最后防线。 */
export function assertHandoffTask(task: string): void {
  if (!task.trim() || task.length > MAX_HANDOFF_TASK_CHARS) throw new Error("交接内容无效或过长");
}

export function normalizeHandoff(handoff: { toAgentId: string; task: string }): {
  toAgentId: string;
  task: string;
} {
  return { toAgentId: handoff.toAgentId.trim(), task: handoff.task.trim() };
}

/** 校验一次交接提议；失败只返回稳定错误码，用户文案由 `handoffErrorText` 给出。 */
export function decideHandoff(
  fromAgentId: string,
  handoff: { toAgentId: string; task: string },
): HandoffDecision {
  const normalized = normalizeHandoff(handoff);
  if (!normalized.toAgentId) return { ok: false, code: "handoff-target-invalid" };
  if (normalized.toAgentId === fromAgentId) return { ok: false, code: "handoff-self" };
  if (!normalized.task || normalized.task.length > MAX_HANDOFF_TASK_CHARS) {
    return { ok: false, code: "handoff-task-invalid" };
  }
  return { ok: true, ...normalized };
}

export function handoffErrorText(code: HandoffDecisionCode): string {
  return HANDOFF_ERROR_TEXT[code];
}
