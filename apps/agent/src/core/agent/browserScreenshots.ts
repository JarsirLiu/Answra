/**
 * 截图临时队列：工具执行时写入，下一次 provider 请求构造时取出并注入图片 part。
 * 只存在于进程内，不写 transcript / durable 事件，取走即清空。
 */
import type { BrowserScreenshot } from "@answra/shared/schema";

const MAX_PER_REQUEST = 3;
const pending = new Map<string, BrowserScreenshot[]>();

export function enqueueBrowserScreenshots(
  sessionId: string,
  images: readonly BrowserScreenshot[],
): void {
  if (images.length === 0) return;
  const list = pending.get(sessionId) ?? [];
  list.push(...images);
  pending.set(sessionId, list.slice(-MAX_PER_REQUEST));
}

export function takeBrowserScreenshots(sessionId: string): readonly BrowserScreenshot[] {
  const list = pending.get(sessionId);
  if (list === undefined || list.length === 0) return [];
  pending.delete(sessionId);
  return list;
}

export function clearBrowserScreenshots(sessionId: string): void {
  pending.delete(sessionId);
}
