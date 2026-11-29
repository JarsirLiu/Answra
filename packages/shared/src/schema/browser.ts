/**
 * 浏览器标签页标识与只读页面快照契约。
 *
 * 页面正文只经 `BrowserPageSnapshot` 进入 Agent 核心，不进入 UI 事实通道
 * （见 `channels/browser.ts` 的 `BrowserWindowState` / `BrowserTabsState`）。
 */
import { z } from "zod";

/** 快照正文上限（UTF-16 code unit）：超出即截断并置 `truncated`。 */
export const BROWSER_SNAPSHOT_TEXT_MAX_CHARS = 12_000;
/** 快照标题上限（UTF-16 code unit）：防止恶意页面用超长标题撑爆上下文。 */
export const BROWSER_SNAPSHOT_TITLE_MAX_CHARS = 512;
/** 单次快照最多携带的元素引用数量。 */
export const BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT = 200;
/** 单个元素标签上限（UTF-16 code unit）：可见文案只作定位提示。 */
export const BROWSER_ELEMENT_LABEL_MAX_CHARS = 120;
/** 单窗口标签页上限；达到上限后新建被拒绝，不静默回收其它标签。 */
export const BROWSER_TAB_MAX_COUNT = 8;

declare const browserTabIdBrand: unique symbol;

/**
 * 标签页标识的稳定形态：`tab_` 前缀 + 1~64 位字母数字短横线。
 * 品牌类型禁止裸字符串冒充；跨进程只在通过 schema 后传递。
 */
export type BrowserTabId = string & { readonly [browserTabIdBrand]: true };

const BROWSER_TAB_ID_PATTERN = /^tab_[A-Za-z0-9-]{1,64}$/;

/** 校验并收窄为品牌 `BrowserTabId`；不合法时抛 `ZodError`。 */
export const browserTabIdSchema = z
  .string()
  .regex(BROWSER_TAB_ID_PATTERN)
  .transform((value) => value as BrowserTabId);

/** 无异常版本，供 IPC 载荷校验使用。 */
export function isBrowserTabId(value: unknown): value is BrowserTabId {
  return typeof value === "string" && BROWSER_TAB_ID_PATTERN.test(value);
}

/** 由已校验字符串构造品牌指向；生产侧（desktop）分配 id 后必须经 schema 校验。 */
export function parseBrowserTabId(value: string): BrowserTabId {
  return browserTabIdSchema.parse(value);
}

/**
 * 可交互元素引用：`ref` 是抓取时递增分配的稳定句柄，不是 CSS/XPath。
 * 页面变化后旧 ref 失效，调用方必须重新抓取快照。
 */
export const browserElementRefSchema = z.strictObject({
  ref: z.string().min(1).max(32),
  tag: z.string().min(1).max(32),
  role: z.string().min(1).max(64).optional(),
  label: z.string().max(BROWSER_ELEMENT_LABEL_MAX_CHARS).optional(),
});

export type BrowserElementRef = z.infer<typeof browserElementRefSchema>;

/**
 * 一次只读抓取的结果。`generation` 由 desktop 按 tab 单调递增，
 * 消费方丢弃不比已见值更大的快照，防止迟到结果覆盖新状态。
 */
export const browserPageSnapshotSchema = z.strictObject({
  tabId: browserTabIdSchema,
  url: z.string(),
  title: z.string().max(BROWSER_SNAPSHOT_TITLE_MAX_CHARS),
  text: z.string().max(BROWSER_SNAPSHOT_TEXT_MAX_CHARS),
  elements: z.array(browserElementRefSchema).max(BROWSER_SNAPSHOT_ELEMENT_MAX_COUNT).readonly(),
  truncated: z.boolean(),
  generation: z.number().int().nonnegative(),
});

export type BrowserPageSnapshot = z.infer<typeof browserPageSnapshotSchema>;
