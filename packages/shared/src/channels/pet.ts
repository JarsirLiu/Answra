/**
 * 桌面形象（桌宠）的 IPC 契约。
 *
 * 状态从主窗口 renderer 流向 main，再由 main 盖章后流向 pet 窗口；动作只从 pet
 * 窗口回到主窗口。`PetActorView` / `PetScene` 是 UI 投影，不属于 `schema/` 的
 * Agent 事实目录。
 */

/** 状态词汇顺序即文档顺序；派生与聚合优先级在 `@answra/shared/pet` 定义。 */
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

/** 办公区分组键；复用 UI `Mode` 词汇，不在 shared 另造 chat/answer。 */
export const PET_MODES = ["conversation", "exam", "interview"] as const;

export type PetMode = (typeof PET_MODES)[number];

export function isPetMode(value: unknown): value is PetMode {
  return typeof value === "string" && (PET_MODES as readonly string[]).includes(value);
}

export const PET_LAYOUTS = ["single", "office"] as const;

export type PetLayout = (typeof PET_LAYOUTS)[number];

export function isPetLayout(value: unknown): value is PetLayout {
  return typeof value === "string" && (PET_LAYOUTS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * renderer → main：一个工位的占用与状态。
 *
 * `conversationId` 缺省表示工位存在但当前没有会话；工位存在性由 report 本身表达，
 * 不靠状态回落猜测。
 */
export interface PetActorReport {
  actorId: string;
  mode: PetMode;
  label: string;
  conversationId?: string;
  state: PetState;
  summary?: string;
}

export function isPetActorReport(value: unknown): value is PetActorReport {
  return (
    isRecord(value) &&
    isNonEmptyString(value.actorId) &&
    isPetMode(value.mode) &&
    typeof value.label === "string" &&
    (value.conversationId === undefined || isNonEmptyString(value.conversationId)) &&
    isPetState(value.state) &&
    (value.summary === undefined || typeof value.summary === "string")
  );
}

/** main 盖好 revision 后保存的工位视图。 */
export interface PetActorView {
  actorId: string;
  mode: PetMode;
  label: string;
  state: PetState;
  summary?: string;
  conversationCount: number;
  revision: number;
}

/** main → pet 窗口的完整场景快照。 */
export interface PetScene {
  layout: PetLayout;
  primaryActorId: string;
  actors: readonly PetActorView[];
}

/** main → pet 窗口的单工位增量；`view: null` 表示该工位已下线。 */
export interface PetActorDelta {
  actorId: string;
  view: PetActorView | null;
}

/** renderer → main：解除占用；不带 conversationId 表示整个工位下线。 */
export interface PetReleaseRequest {
  actorId: string;
  conversationId?: string;
}

export function isPetReleaseRequest(value: unknown): value is PetReleaseRequest {
  return (
    isRecord(value) &&
    isNonEmptyString(value.actorId) &&
    (value.conversationId === undefined || isNonEmptyString(value.conversationId))
  );
}

/** renderer → main：谁是主 actor。选择规则是产品判断，只在 renderer 侧实现。 */
export interface PetSceneIntent {
  primaryActorId: string;
}

export function isPetSceneIntent(value: unknown): value is PetSceneIntent {
  return isRecord(value) && isNonEmptyString(value.primaryActorId);
}

/**
 * 桌宠动作白名单：只表达用户意图，不携带任意命令或内容。
 * `menu` 由主进程直接展开原生菜单，不转发给渲染器。
 */
export const PET_ACTIONS = ["focus", "menu", "capture", "settings", "layout"] as const;

export type PetActionType = (typeof PET_ACTIONS)[number];

export type PetAction =
  | { type: "focus"; actorId?: string; conversationId?: string }
  | { type: "menu"; actorId?: string }
  | { type: "capture" }
  | { type: "settings" }
  | { type: "layout"; layout: PetLayout };

export function isPetAction(value: unknown): value is PetAction {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "focus":
      return (
        (value.actorId === undefined || isNonEmptyString(value.actorId)) &&
        (value.conversationId === undefined || isNonEmptyString(value.conversationId))
      );
    case "menu":
      return value.actorId === undefined || isNonEmptyString(value.actorId);
    case "layout":
      return isPetLayout(value.layout);
    case "capture":
    case "settings":
      return true;
    default:
      return false;
  }
}

/** 桌宠开关；位置与布局属于窗口状态，不进入这里。 */
export interface PetSettings {
  enabled: boolean;
}

/** 气泡语气：只影响样式，不改变文本来源。 */
export const PET_SPEECH_TONES = ["reply", "error", "status"] as const;

export type PetSpeechTone = (typeof PET_SPEECH_TONES)[number];

/**
 * 主 renderer → main：一段可展示的短文本。
 *
 * `final` 只用于让生产者侧的节流立即收口；main 不解释它，也不据此改窗口尺寸。
 */
export interface PetSpeechDraft {
  actorId: string;
  text: string;
  tone: PetSpeechTone;
  final: boolean;
}

/** main → pet：盖章后的气泡文本；`revision` 按 actor 单调，供渲染器丢弃乱序。 */
export interface PetSpeech extends PetSpeechDraft {
  revision: number;
}

function isSpeechTone(value: unknown): value is PetSpeechTone {
  return typeof value === "string" && (PET_SPEECH_TONES as readonly string[]).includes(value);
}

export function isPetSpeechDraft(value: unknown): value is PetSpeechDraft {
  return (
    isRecord(value) &&
    isNonEmptyString(value.actorId) &&
    isNonEmptyString(value.text) &&
    isSpeechTone(value.tone) &&
    typeof value.final === "boolean"
  );
}

/** `single` 布局的固定窗口尺寸（CSS 像素）。 */
export const PET_WINDOW_SIZE = { width: 128, height: 156 } as const;

/** `single` 带气泡时的窗口尺寸：向上、向左扩出气泡区，角色屏幕位置不变。 */
export const PET_SPEECH_SIZE = { width: 260, height: 248 } as const;

/** `office` 布局的初始窗口尺寸；工位坐标由布局资产决定。 */
export const PET_OFFICE_SIZE = { width: 520, height: 360 } as const;

/** 气泡在最后一次文本后保留多久；main 收起窗口与渲染器清空文本共用这个值。 */
export const PET_SPEECH_HOLD_MS = 9000;

/** 尺寸只由布局（以及 single 的气泡区）派生，controller 与渲染器都不写死宽高。 */
export function petWindowSize(
  layout: PetLayout,
  options?: { speech?: boolean },
): { width: number; height: number } {
  if (layout === "office") return PET_OFFICE_SIZE;
  return options?.speech ? PET_SPEECH_SIZE : PET_WINDOW_SIZE;
}

export const PetChannels = {
  /** 主窗口 renderer 上报一个工位的占用与状态。 */
  Report: "answra:pet:report",
  /** 主窗口 renderer 解除占用或下线工位。 */
  Release: "answra:pet:release",
  /** 主窗口 renderer 声明主 actor。 */
  SceneIntent: "answra:pet:scene-intent",
  /** 主窗口 renderer 上报一段气泡文本。 */
  Speak: "answra:pet:speak",
  /** 主进程把盖章后的气泡文本推给 pet 窗口。 */
  Speech: "answra:pet:speech",
  /** 主进程把完整场景快照推给 pet 窗口。 */
  Scene: "answra:pet:scene",
  /** 主进程把单个工位增量推给 pet 窗口。 */
  Actor: "answra:pet:actor",
  /** pet 窗口就绪后请求当前场景。 */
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
  [PetChannels.Report]: { request: PetActorReport; response: undefined };
  [PetChannels.Release]: { request: PetReleaseRequest; response: undefined };
  [PetChannels.SceneIntent]: { request: PetSceneIntent; response: undefined };
  [PetChannels.Speak]: { request: PetSpeechDraft; response: undefined };
  [PetChannels.Speech]: { request: PetSpeech; response: undefined };
  [PetChannels.Scene]: { request: undefined; response: undefined };
  [PetChannels.Actor]: { request: undefined; response: undefined };
  [PetChannels.Ready]: { request: undefined; response: undefined };
  [PetChannels.Action]: { request: PetAction; response: undefined };
  [PetChannels.ActionForwarded]: { request: PetAction; response: undefined };
  [PetChannels.GetSettings]: { request: undefined; response: PetSettings };
  [PetChannels.SetEnabled]: { request: { enabled: boolean }; response: PetSettings };
  [PetChannels.SettingsChanged]: { request: PetSettings; response: undefined };
  [PetChannels.SetPassthrough]: { request: { ignore: boolean }; response: undefined };
}
