/**
 * 桌宠状态派生：只读中立活动事实与连接状态，不读 store、不订阅频道、不产生第二套状态。
 * 优先级由 `@answra/shared/pet` 的 `PET_STATE_PRIORITY` 统一定义，聚合与派生共用。
 */

import type { AgentConnectionState, PetState } from "@answra/shared";
import { dominantPetState } from "@answra/shared/pet";
import type { ConversationActivity } from "../session/activityFacts";

/** 状态派生唯一入口；候选状态的优先级由 shared 表决定，渲染器不自行判断。 */
export function derivePetState(
  connection: AgentConnectionState | undefined,
  activity: ConversationActivity | undefined,
): PetState {
  const candidates: PetState[] = [];
  if (connection && connection.status !== "connected") candidates.push("offline");
  if (activity?.error) candidates.push("error");
  if (activity?.listening) candidates.push("listening");
  if (activity?.working) candidates.push("working");
  if (activity?.thinking) candidates.push("thinking");
  if (activity?.replying) candidates.push("replying");
  if (activity?.waiting) candidates.push("waiting");
  if (activity?.speaking) candidates.push("speaking");
  return dominantPetState(candidates);
}

/** 本地静态文案；不与模型输出、工具输入或路径混用。 */
export const PET_STATE_LABELS: Record<PetState, string> = {
  offline: "离线",
  idle: "待机",
  listening: "在听",
  thinking: "思考中",
  working: "处理中",
  replying: "回复中",
  waiting: "排队中",
  done: "完成",
  error: "出错了",
  speaking: "说话中",
};

/** 运行中的状态集合：进入终态时插入一次短暂的 done。 */
export const PET_ACTIVE_STATES: ReadonlySet<PetState> = new Set<PetState>([
  "listening",
  "thinking",
  "working",
  "replying",
  "waiting",
  "speaking",
]);
