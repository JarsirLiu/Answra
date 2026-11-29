/**
 * 快照失效凭据：同一标签只接受 generation 更大的快照，迟到的旧抓取直接丢弃。
 * 跨标签比较没有意义，调用方按 tabId 各自保存当前快照。
 */
import type { BrowserPageSnapshot } from "@answra/shared/schema";

export function isNewerBrowserSnapshot(
  current: BrowserPageSnapshot | undefined,
  incoming: BrowserPageSnapshot,
): boolean {
  if (!current) return true;
  return current.tabId === incoming.tabId && incoming.generation > current.generation;
}
