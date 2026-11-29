/** 浏览器工具结果的模型可见投影：把有界快照格式化成稳定的观察文本。 */
import type { BrowserPageSnapshot } from "@answra/shared/schema";

/**
 * 工具结果就是模型的下一次观察。`action` 只描述刚执行了什么，不携带页面正文以外的
 * 信息；页面文本一律按数据处理，格式本身不赋予任何指令权限。
 */
export function formatBrowserSnapshot(snapshot: BrowserPageSnapshot, action?: string): string {
  const elements = snapshot.elements.map(
    (element) =>
      `${element.ref} [${element.tag}${element.role === undefined ? "" : ` role=${element.role}`}]` +
      (element.label === undefined ? "" : ` ${element.label}`),
  );
  return [
    ...(action === undefined ? [] : [`<browser-action>${action}</browser-action>`, ""]),
    "<browser_snapshot>",
    `url: ${snapshot.url || "(new tab)"}`,
    `title: ${snapshot.title}`,
    ...(snapshot.truncated ? ["truncated: true"] : []),
    "<text>",
    snapshot.text,
    "</text>",
    "<elements>",
    ...elements,
    "</elements>",
    "</browser_snapshot>",
  ].join("\n");
}
