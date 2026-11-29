/**
 * 页面上下文里唯一的只读探测脚本。
 *
 * 只读取标题、可见正文与可交互元素，不改 DOM、不发网络请求、不调用页面提供的函数。
 * 由 desktop 通过 `Runtime.evaluate` 执行，返回 `unknown`；真正的校验、截断与元素编号
 * 在 agent 的 `buildBrowserPageSnapshot` 完成。元素上限这里是预筛，比 agent 的预算宽。
 */
import {
  BROWSER_ELEMENT_SELECTOR,
  BROWSER_IS_VISIBLE_SOURCE,
  BROWSER_LABEL_OF_SOURCE,
} from "./elementQuery";

const PROBE_ELEMENT_LIMIT = 300;
/** 传输上限：比快照预算宽，避免把整页正文搬过 CDP。 */
const PROBE_TEXT_LIMIT_CODE_UNITS = 100_000;

export const READ_PAGE_PROBE_SCRIPT = `(() => {
  const elementLimit = ${PROBE_ELEMENT_LIMIT};
  const textLimit = ${PROBE_TEXT_LIMIT_CODE_UNITS};
  const normalize = (value) => String(value ?? "").replace(/\\s+/g, " ").trim();
  ${BROWSER_IS_VISIBLE_SOURCE}
  ${BROWSER_LABEL_OF_SOURCE}
  const elements = Array.from(
    document.querySelectorAll(${JSON.stringify(BROWSER_ELEMENT_SELECTOR)}),
  )
    .filter(isVisible)
    .slice(0, elementLimit)
    .map((element) => {
      const role = element.getAttribute("role");
      return {
        tag: element.tagName.toLowerCase(),
        ...(role ? { role } : {}),
        label: labelOf(element),
      };
    });
  const body = document.body;
  const text = normalize(body && (body.innerText || body.textContent)).slice(0, textLimit);
  return { title: document.title, text, elements };
})()`;
