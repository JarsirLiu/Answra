/**
 * 有界快照构建：探测结果 → 校验 → 截断 → `BrowserPageSnapshot`。
 *
 * 规则全部是纯函数：正文、标题、元素标签分别按 shared 的预算截断，触顶即置
 * `truncated`；元素 `ref` 按顺序分配 `e1..eN`，不生成选择器。页面文本只被当数据，
 * 不在这里赋予任何指令语义。
 */
import {
  BROWSER_ELEMENT_LABEL_MAX_CHARS,
  BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT,
  BROWSER_SNAPSHOT_TEXT_MAX_CHARS,
  BROWSER_SNAPSHOT_TITLE_MAX_CHARS,
  type BrowserPageSnapshot,
  type BrowserTabId,
  browserPageSnapshotSchema,
} from "@answra/shared/schema";
import { browserPageProbeSchema } from "./probe";

export type BrowserSnapshotBuildResult =
  | { readonly ok: true; readonly snapshot: BrowserPageSnapshot }
  | { readonly ok: false; readonly reason: "invalid-probe" };

export interface BrowserSnapshotRequest {
  readonly tabId: BrowserTabId;
  /** desktop 按标签单调递增；同一次导航内不得复用。 */
  readonly generation: number;
  /** 宿主读取的权威地址（webContents），不取页面自报值。 */
  readonly url: string;
  /** 探测脚本的原始输出；在此边界之前是不可信 `unknown`。 */
  readonly probe: unknown;
}

export function buildBrowserPageSnapshot(
  request: BrowserSnapshotRequest,
): BrowserSnapshotBuildResult {
  const parsed = browserPageProbeSchema.safeParse(request.probe);
  if (!parsed.success) return { ok: false, reason: "invalid-probe" };

  const title = truncateToBudget(parsed.data.title, BROWSER_SNAPSHOT_TITLE_MAX_CHARS);
  const text = truncateToBudget(parsed.data.text, BROWSER_SNAPSHOT_TEXT_MAX_CHARS);
  const budgetedElements = parsed.data.elements.slice(0, BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT);
  const elementsTruncated = parsed.data.elements.length > BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT;

  let labelsTruncated = false;
  const elements = budgetedElements.map((element, index) => {
    const label =
      element.label === undefined
        ? undefined
        : truncateToBudget(element.label, BROWSER_ELEMENT_LABEL_MAX_CHARS);
    if (label?.truncated) labelsTruncated = true;
    return {
      ref: `e${index + 1}`,
      tag: element.tag,
      ...(element.role === undefined ? {} : { role: element.role }),
      ...(label === undefined ? {} : { label: label.value }),
    };
  });

  const snapshot = browserPageSnapshotSchema.parse({
    tabId: request.tabId,
    url: request.url,
    title: title.value,
    text: text.value,
    elements,
    truncated: title.truncated || text.truncated || elementsTruncated || labelsTruncated,
    generation: request.generation,
  });
  return { ok: true, snapshot };
}

/**
 * 按 UTF-16 长度截断，且不切断代理对（emoji 等非 BMP 字符）。
 * `Code unit` 与 shared 的 `*_MAX_CHARS` 口径一致。
 */
function truncateToBudget(
  value: string,
  maxCodeUnits: number,
): { readonly value: string; readonly truncated: boolean } {
  if (value.length <= maxCodeUnits) return { value, truncated: false };
  let end = maxCodeUnits;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { value: value.slice(0, end), truncated: true };
}
