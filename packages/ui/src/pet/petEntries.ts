import type { PetAction } from "@answra/shared";
import type { LucideIcon } from "lucide-react";
import {
  AudioLines,
  ClipboardList,
  Globe,
  LayoutGrid,
  MessagesSquare,
  Settings,
} from "lucide-react";

export interface PetEntryDefinition {
  id: "chat" | "exam" | "interview" | "office" | "browser" | "settings";
  label: string;
  icon: LucideIcon;
  action: PetAction;
  /** 浅弧抬升像素：中间高、两端低。 */
  lift: number;
  /** 弹出顺序：中间入口先出现。 */
  order: number;
}

/** 悬浮意图与移出宽限：给鼠标留出从宠物移到入口的时间，手扫过时不误弹。 */
export const PET_ENTRY_OPEN_DELAY_MS = 150;
export const PET_ENTRY_CLOSE_DELAY_MS = 200;

/**
 * 单层扇形入口：同一行从左到右排开，中间高、两端低的浅弧。
 * 顺序与产品清单一致；只表达用户意图，动作由 main 白名单转发。
 */
export const PET_ENTRIES: readonly PetEntryDefinition[] = [
  {
    id: "chat",
    label: "对话",
    icon: MessagesSquare,
    action: { type: "chat" },
    lift: 0,
    order: 2,
  },
  {
    id: "exam",
    label: "答题",
    icon: ClipboardList,
    action: { type: "capture" },
    lift: 6,
    order: 1,
  },
  {
    id: "interview",
    label: "面试",
    icon: AudioLines,
    action: { type: "interview" },
    lift: 10,
    order: 0,
  },
  {
    id: "office",
    label: "办公区",
    icon: LayoutGrid,
    action: { type: "layout", layout: "office" },
    lift: 10,
    order: 0,
  },
  {
    id: "browser",
    label: "浏览器",
    icon: Globe,
    action: { type: "browser" },
    lift: 6,
    order: 1,
  },
  {
    id: "settings",
    label: "设置",
    icon: Settings,
    action: { type: "settings" },
    lift: 0,
    order: 2,
  },
];
