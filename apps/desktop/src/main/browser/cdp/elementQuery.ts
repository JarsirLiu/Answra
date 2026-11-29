/**
 * 探测脚本与动作脚本共用的元素查询定义。
 * 两处必须用同一套选择器与可见性判定，否则快照里的 eN 会指向不同的元素。
 */

export const BROWSER_ELEMENT_SELECTOR =
  "a[href], button, input, select, textarea, [role=button], [role=link], [contenteditable=true]";

/** 内联到 Runtime.evaluate 表达式里的可见性判定；与探测脚本逐字一致。 */
export const BROWSER_IS_VISIBLE_SOURCE = `const isVisible = (element) => {
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
};`;

/** 元素标签的归一化；与探测脚本一致，用于动作前的快照复核。 */
export const BROWSER_LABEL_OF_SOURCE = `const labelOf = (element) =>
  String(
    element.getAttribute("aria-label") ||
      element.innerText ||
      element.textContent ||
      element.value ||
      element.getAttribute("alt") ||
      element.title ||
      "",
  )
    .replace(/\\s+/g, " ")
    .trim()
    .slice(0, 200);`;

/** 把快照 ref 转成当前页面里的 nth 可见元素；标签复核由调用脚本完成。 */
export const BROWSER_FIND_BY_REF_SOURCE = `const findByRef = (ref) => {
  const index = Number(ref.slice(1)) - 1;
  const elements = Array.from(document.querySelectorAll(${JSON.stringify(BROWSER_ELEMENT_SELECTOR)}))
    .filter(isVisible)
    .slice(0, 300);
  return elements[index];
};`;
