/**
 * 页面上下文里唯一的只读探测脚本。
 *
 * 只读取标题、可见正文与可交互元素，不改 DOM、不发网络请求、不调用页面提供的函数。
 * 由 desktop 通过 `Runtime.evaluate` 执行，返回 `unknown`；真正的校验、截断与元素编号
 * 在 agent 的 `buildBrowserPageSnapshot` 完成。元素上限这里是预筛，比 agent 的预算宽。
 */
const PROBE_ELEMENT_LIMIT = 300;
/** 传输上限：比快照预算宽，避免把整页正文搬过 CDP。 */
const PROBE_TEXT_LIMIT_CODE_UNITS = 100_000;

export const READ_PAGE_PROBE_SCRIPT = `(() => {
  const elementLimit = ${PROBE_ELEMENT_LIMIT};
  const textLimit = ${PROBE_TEXT_LIMIT_CODE_UNITS};
  const normalize = (value) => String(value ?? "").replace(/\\s+/g, " ").trim();
  const isVisible = (element) => {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const labelOf = (element) =>
    normalize(
      element.getAttribute("aria-label") ||
        element.innerText ||
        element.textContent ||
        element.value ||
        element.getAttribute("alt") ||
        element.title ||
        "",
    ).slice(0, 200);
  const elements = Array.from(
    document.querySelectorAll(
      "a[href], button, input, select, textarea, [role=button], [role=link], [contenteditable=true]",
    ),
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
