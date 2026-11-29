/**
 * 按快照 ref 执行 click / fill 的受控页面脚本。
 *
 * 由 desktop 主进程经 `Runtime.evaluate` 执行：脚本本身是固定的，只有 ref / 期望标签 /
 * 填写值以 JSON 字面量注入，不接受模型传入的选择器、脚本或坐标。元素查询与可见性判定
 * 与只读探测脚本共用同一份定义，保证快照里的 eN 在动作时指向同一个元素。
 */
import {
  BROWSER_FIND_BY_REF_SOURCE,
  BROWSER_IS_VISIBLE_SOURCE,
  BROWSER_LABEL_OF_SOURCE,
} from "./elementQuery";

export interface BrowserActionOutcome {
  ok: boolean;
  error?: "ref-not-found" | "label-mismatch" | "action-failed";
}

function preamble(ref: string, label: string | undefined): string {
  return [
    "(function () {",
    BROWSER_IS_VISIBLE_SOURCE,
    BROWSER_LABEL_OF_SOURCE,
    BROWSER_FIND_BY_REF_SOURCE,
    `const ref = ${JSON.stringify(ref)};`,
    `const expectedLabel = ${label === undefined ? "undefined" : JSON.stringify(label)};`,
    "const element = findByRef(ref);",
    'if (!element) return { ok: false, error: "ref-not-found" };',
    'if (expectedLabel !== undefined && labelOf(element) !== expectedLabel) return { ok: false, error: "label-mismatch" };',
  ].join("\n");
}

const POSTAMBLE = "return { ok: true }; })()";

export function buildClickScript(ref: string, label?: string): string {
  return [
    preamble(ref, label),
    "try {",
    "  element.click();",
    "} catch (_error) {",
    '  return { ok: false, error: "action-failed" };',
    "}",
    POSTAMBLE,
  ].join("\n");
}

export function buildFillScript(ref: string, value: string, label?: string): string {
  return [
    preamble(ref, label),
    "try {",
    '  if (!("value" in element) && !element.isContentEditable) return { ok: false, error: "action-failed" };',
    `  const nextValue = ${JSON.stringify(value)};`,
    '  if ("value" in element) {',
    '    const setter = Object.getOwnPropertyDescriptor(element.constructor.prototype, "value")?.set;',
    "    if (setter) setter.call(element, nextValue);",
    "    else element.value = nextValue;",
    '    element.dispatchEvent(new Event("input", { bubbles: true }));',
    '    element.dispatchEvent(new Event("change", { bubbles: true }));',
    "  } else {",
    "    element.textContent = nextValue;",
    '    element.dispatchEvent(new Event("input", { bubbles: true }));',
    "  }",
    "} catch (_error) {",
    '  return { ok: false, error: "action-failed" };',
    "}",
    POSTAMBLE,
  ].join("\n");
}

/** CDP 返回值只取 ok/error；结构不符一律当作动作失败，不吞。 */
export function readActionOutcome(value: unknown): BrowserActionOutcome {
  if (typeof value !== "object" || value === null) return { ok: false, error: "action-failed" };
  const ok = (value as { ok?: unknown }).ok;
  if (ok === true) return { ok: true };
  const error = (value as { error?: unknown }).error;
  if (error === "ref-not-found" || error === "label-mismatch" || error === "action-failed") {
    return { ok: false, error };
  }
  return { ok: false, error: "action-failed" };
}
