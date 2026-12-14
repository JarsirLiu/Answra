/**
 * 桌面形象（桌宠）的 IPC 契约。
 *
 * 状态只从拥有投影的主窗口流向 pet 窗口；动作只从 pet 窗口回到主窗口。
 * `PetView` 是 UI 投影，不属于 `schema/` 的 Agent 事实目录。
 */

/** 状态词汇顺序即文档顺序；派生优先级在 renderer 的 `derivePetState` 中定义。 */
export const PET_STATES = [
  "offline",
  "idle",
  "listening",
  "thinking",
  "working",
  "replying",
  "waiting",
  "done",
  "error",
  "speaking",
] as const;

export type PetState = (typeof PET_STATES)[number];

export function isPetState(value: unknown): value is PetState {
  return typeof value === "string" && (PET_STATES as readonly string[]).includes(value);
}

/**
 * 桌宠动作白名单：只表达用户意图，不携带任意命令或内容。
 * `menu` 由主进程直接展开原生菜单，不转发给渲染器。
 */
export const PET_ACTIONS = ["open", "capture", "settings", "menu"] as const;

export type PetActionType = (typeof PET_ACTIONS)[number];

export interface PetAction {
  type: PetActionType;
}

export function isPetAction(value: unknown): value is PetAction {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    (PET_ACTIONS as readonly string[]).includes(value.type)
  );
}

/** 主窗口 renderer 上报的状态；revision 由主进程盖章，渲染器不参与排序。 */
export interface PetView {
  state: PetState;
  revision: number;
}

/** 桌宠开关；位置属于窗口状态，不进入这里。 */
export interface PetSettings {
  enabled: boolean;
}

/** 主进程推给 pet 窗口的完整展示状态。 */
export interface PetWindowState {
  view: PetView;
}

/** 与 CSS 舞台保持一致的固定窗口尺寸（CSS 像素）。 */
export const PET_WINDOW_SIZE = { width: 128, height: 156 } as const;

export const PetChannels = {
  /** 主窗口 renderer 上报派生后的状态。 */
  Publish: "answra:pet:publish",
  /** 主进程把带 revision 的状态推给 pet 窗口。 */
  State: "answra:pet:state",
  /** pet 窗口就绪后请求当前状态。 */
  Ready: "answra:pet:ready",
  /** pet 窗口发起白名单动作。 */
  Action: "answra:pet:action",
  /** 主进程把动作转发回主窗口 renderer。 */
  ActionForwarded: "answra:pet:action-forwarded",
  /** 主窗口设置页读取桌宠开关。 */
  GetSettings: "answra:pet:get-settings",
  /** 主窗口设置页切换桌宠开关。 */
  SetEnabled: "answra:pet:set-enabled",
  /** 主进程把开关变化广播给所有关心方（设置页与根组件）。 */
  SettingsChanged: "answra:pet:settings-changed",
  /** pet 窗口切换点击穿透；`ignore=true` 表示透明区域放行鼠标。 */
  SetPassthrough: "answra:pet:set-passthrough",
} as const;

export interface PetChannelMap {
  [PetChannels.Publish]: { request: PetState; response: undefined };
  [PetChannels.State]: { request: undefined; response: undefined };
  [PetChannels.Ready]: { request: undefined; response: undefined };
  [PetChannels.Action]: { request: PetAction; response: undefined };
  [PetChannels.ActionForwarded]: { request: PetAction; response: undefined };
  [PetChannels.GetSettings]: { request: undefined; response: PetSettings };
  [PetChannels.SetEnabled]: { request: { enabled: boolean }; response: PetSettings };
  [PetChannels.SettingsChanged]: { request: PetSettings; response: undefined };
  [PetChannels.SetPassthrough]: { request: { ignore: boolean }; response: undefined };
}
