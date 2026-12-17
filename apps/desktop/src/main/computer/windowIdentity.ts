/**
 * 窗口身份的纯策略：只读窗口列表的不透明引用同时区分 nativeId、进程号与进程 creation time。
 * 仅用于信息展示的稳定 id，不参与任何输入目标绑定。
 */
import type { PlatformWindow } from "./ports/computerPlatformAdapter";

type WindowIdentityFacts = Pick<PlatformWindow, "nativeId" | "processId" | "processCreationTime">;

/** 生成窗口登记表的唯一键；同一 nativeId 的不同进程身份会得到不同 id。 */
export function windowIdentityKey(window: WindowIdentityFacts): string {
  return `${window.nativeId}|${window.processId ?? "unknown"}|${window.processCreationTime ?? "unknown"}`;
}
