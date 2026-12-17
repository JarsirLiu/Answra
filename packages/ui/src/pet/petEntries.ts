import type { PetAction } from "@answra/shared";
import type { LucideIcon } from "lucide-react";
import { AudioLines, ClipboardList, Globe, MessagesSquare, Settings } from "lucide-react";

export interface PetEntryDefinition {
  id: "chat" | "exam" | "interview" | "browser" | "settings";
  label: string;
  icon: LucideIcon;
  action: PetAction;
  /** 浅弧抬升像素：中间高、两端低。 */
  lift: number;
}

/**
 * 单层浅弧功能入口：同一行从左到右排开，中间高、两端低。
 * 对话既保留右下角图标快捷进入当前会话，也保留为入口列表里的“对话”功能入口；
 * 办公区暂不提供入口。这里只表达功能入口，动作由 main 白名单转发。
 */
export const PET_ENTRIES: readonly PetEntryDefinition[] = [
  {
    id: "chat",
    label: "对话",
    icon: MessagesSquare,
    action: { type: "chat" },
    lift: 0,
  },
  {
    id: "exam",
    label: "答题",
    icon: ClipboardList,
    action: { type: "capture" },
    lift: 6,
  },
  {
    id: "interview",
    label: "面试",
    icon: AudioLines,
    action: { type: "interview" },
    lift: 10,
  },
  {
    id: "browser",
    label: "浏览器",
    icon: Globe,
    action: { type: "browser" },
    lift: 6,
  },
  {
    id: "settings",
    label: "设置",
    icon: Settings,
    action: { type: "settings" },
    lift: 0,
  },
];
