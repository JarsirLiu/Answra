/**
 * 桌宠状态派生：只读中立活动事实与连接状态，不读 store、不订阅频道、不产生第二套状态。
 * 优先级固定为 offline > error > listening > working > thinking > replying > waiting > speaking > idle。
 */
import type { AgentConnectionState, PetState } from "@answra/shared";
import type { ActivitySnapshot, ConversationActivity } from "../session/activityFacts";

/**
 * 一次活动的紧急度：与 `derivePetState` 的优先级一致，用于多 actor 聚合时选出主活动。
 * 数值只在这里定义，新增状态必须同步两处，避免聚合与派生说两套话。
 */
function activityRank(activity: ConversationActivity): number {
  if (activity.error) return 7;
  if (activity.listening) return 6;
  if (activity.working) return 5;
  if (activity.thinking) return 4;
  if (activity.replying) return 3;
  if (activity.waiting) return 2;
  if (activity.speaking) return 1;
  return 0;
}

/**
 * 多个 actor 同时有活动时选一个代表：只有列表形态的「主桌宠」需要，
 * 办公室阶段每个工位各自派生，不经过这里。
 */
export function aggregateActivity(snapshot: ActivitySnapshot): ConversationActivity | undefined {
  let best: ConversationActivity | undefined;
  let bestRank = 0;
  for (const activity of Object.values(snapshot)) {
    const rank = activityRank(activity);
    if (rank > bestRank) {
      best = activity;
      bestRank = rank;
    }
  }
  return best;
}

/** 状态派生唯一入口；优先级写在这里，渲染器不自行判断。 */
export function derivePetState(
  connection: AgentConnectionState | undefined,
  activity: ConversationActivity | undefined,
): PetState {
  if (connection && connection.status !== "connected") return "offline";
  if (activity?.error) return "error";
  if (activity?.listening) return "listening";
  if (activity?.working) return "working";
  if (activity?.thinking) return "thinking";
  if (activity?.replying) return "replying";
  if (activity?.waiting) return "waiting";
  if (activity?.speaking) return "speaking";
  return "idle";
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
