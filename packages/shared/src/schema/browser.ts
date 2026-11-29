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

/**
 * 浏览器工具命令：agent → desktop 的窄反向请求。
 * 不传 CDP 方法名、脚本、选择器或文件路径；desktop 只执行平台原语。
 */
export const BROWSER_REF_PATTERN = /^e[1-9]\d*$/;
/** 单次填写文本上限：超出由工具在执行前拒绝，不静默截断。 */
export const BROWSER_FILL_VALUE_MAX_CHARS = 4_096;
/** 工具命令里的 URL 上限；与地址栏一致。 */
export const BROWSER_NAVIGATE_URL_MAX_CHARS = 2_048;
/** 单次页面内 JS 脚本上限；超出由工具在执行前拒绝。 */
export const BROWSER_EVAL_SCRIPT_MAX_CHARS = 16_000;
/** 求值结果模型可见文本上限；超出截断。 */
export const BROWSER_EVAL_RESULT_MAX_CHARS = 40_000;
/** 截图传输上限（字节）与像素上限；防止大图撑爆上下文。 */
export const BROWSER_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const BROWSER_SCREENSHOT_MAX_EDGE = 2_000;

/** 标签事实：residency 是 agent 状态机的词汇，这里跨进程仍只传字面量。 */
export const browserTabDescriptorSchema = z.strictObject({
  tabId: browserTabIdSchema,
  title: z.string().max(BROWSER_SNAPSHOT_TITLE_MAX_CHARS),
  url: z.string(),
  residency: z.enum(["active", "background", "suspended"]),
});
export type BrowserTabDescriptor = z.infer<typeof browserTabDescriptorSchema>;

export const browserExecuteCommandSchema = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("list-tabs") }),
  z.strictObject({
    method: z.literal("new-tab"),
    url: z
      .string()
      .max(BROWSER_NAVIGATE_URL_MAX_CHARS)
      .refine(
        (value) => !/^[a-z][a-z0-9+.-]*:/i.test(value) || /^https?:\/\//i.test(value),
        "只接受 http(s) 地址",
      )
      .optional(),
  }),
  z.strictObject({ method: z.literal("close-tab"), tabId: browserTabIdSchema }),
  z.strictObject({ method: z.literal("select-tab"), tabId: browserTabIdSchema }),
  z.strictObject({ method: z.literal("snapshot"), tabId: browserTabIdSchema }),
  z.strictObject({
    method: z.literal("navigate"),
    tabId: browserTabIdSchema,
    url: z
      .string()
      .min(1)
      .max(BROWSER_NAVIGATE_URL_MAX_CHARS)
      .refine(
        (value) => !/^[a-z][a-z0-9+.-]*:/i.test(value) || /^https?:\/\//i.test(value),
        "只接受 http(s) 地址",
      ),
  }),
  z.strictObject({
    method: z.literal("click"),
    tabId: browserTabIdSchema,
    ref: z.string().regex(BROWSER_REF_PATTERN),
    /** 快照时看到的标签；执行前复核，页面已变则拒绝，防止误点。 */
    label: z.string().max(BROWSER_ELEMENT_LABEL_MAX_CHARS).optional(),
  }),
  z.strictObject({
    method: z.literal("fill"),
    tabId: browserTabIdSchema,
    ref: z.string().regex(BROWSER_REF_PATTERN),
    value: z.string().max(BROWSER_FILL_VALUE_MAX_CHARS),
    label: z.string().max(BROWSER_ELEMENT_LABEL_MAX_CHARS).optional(),
  }),
  z.strictObject({
    method: z.literal("evaluate"),
    tabId: browserTabIdSchema,
    script: z.string().min(1).max(BROWSER_EVAL_SCRIPT_MAX_CHARS),
  }),
  z.strictObject({
    method: z.literal("screenshot"),
    tabId: browserTabIdSchema,
    fullPage: z.boolean().optional(),
  }),
]);
export type BrowserExecuteCommand = z.infer<typeof browserExecuteCommandSchema>;

export const BROWSER_EXECUTE_ERROR_CODES = [
  "invalid-command",
  "browser-closed",
  "tab-missing",
  "snapshot-failed",
  "navigation-failed",
  "action-failed",
  "evaluation-failed",
  "screenshot-failed",
  "timeout",
] as const;

/** 截图载荷：base64 字节 + 媒体类型 + 原图像素尺寸，供 agent 判断预算。 */
export const browserScreenshotSchema = z.strictObject({
  mediaType: z.enum(["image/jpeg", "image/png"]),
  base64: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type BrowserScreenshot = z.infer<typeof browserScreenshotSchema>;

/** 成功结果按命令返回不同载体；模型只看格式化后的文本，不看原始 DTO。 */
export const browserExecuteResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal("snapshot"),
    snapshot: browserPageSnapshotSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal("tabs"),
    tabs: z.array(browserTabDescriptorSchema).readonly(),
  }),
  z.strictObject({ ok: z.literal(true), kind: z.literal("tab"), tabId: browserTabIdSchema }),
  z.strictObject({ ok: z.literal(true), kind: z.literal("void") }),
  z.strictObject({ ok: z.literal(true), kind: z.literal("evaluation"), value: z.unknown() }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal("screenshot"),
    image: browserScreenshotSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum(BROWSER_EXECUTE_ERROR_CODES),
    message: z.string().max(512),
  }),
]);
export type BrowserExecuteResult = z.infer<typeof browserExecuteResultSchema>;
