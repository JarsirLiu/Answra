/**
 * L4 可访问性扫描：在布局夹具的真实 Chromium 里运行 axe-core。
 *
 * 只收 WCAG A/AA 的机检规则。best-practice 与文档结构规则（`region`、
 * `landmark-one-main`、`page-has-heading-one`）描述的是「一个完整页面」，而这里
 * 渲染的是悬浮窗里的一段 DOM，用它们判定只会得到结构上必然的矛盾结论。
 *
 * 扫描范围是整个 `document.body`：外壳挂在 body 下，只看 `.overlay-root` 会漏掉
 * 挂在宿主 body 上的浮层（菜单、tooltip）。以 body 为范围后 `html-has-lang`、
 * `document-title` 这类描述 `<html>` 的规则自然变成 inapplicable，不需要豁免名单。
 *
 * 判定范围与豁免理由见 docs/notes/implemented/testing/2026-12-06-ui-a11y-axe-layer.md。
 */
import axe from "axe-core";

/** WCAG 2.0 / 2.1 / 2.2 的 A 与 AA 级规则。 */
const WCAG_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/**
 * 对比度规则在本层显式停用：外壳与面板的背景都是半透明的，有效背景是用户桌面，
 * 不是常量。实测同一条用例连续运行会在 `incomplete` 与 `violation` 之间摇摆——
 * 给夹具钉一个固定底色能让它「稳定」，代价是把「随桌面壁纸变化」这个产品事实抹掉，
 * 换来的是一个与真实使用场景无关的绿灯。对比度留给实机验收与真窗口层。
 */
const UNDECIDABLE_RULES = { "color-contrast": { enabled: false } };

/**
 * 跑一次扫描。返回完整结果而不是只返回 `violations`：`incomplete` 表示「引擎没有
 * 能力判定」，与「判定通过」是两件事，调用方需要分别处理，不能把它当绿灯。
 */
export async function scanShell(): Promise<axe.AxeResults> {
  return axe.run(document.body, {
    runOnly: { type: "tag", values: WCAG_AA_TAGS },
    rules: UNDECIDABLE_RULES,
  });
}

/** 把 axe 规则结果压成可读行：规则、影响等级、说明与命中节点。 */
export function describeResults(results: axe.Result[]): string[] {
  return results.map((result) => {
    const nodes = result.nodes.map((node) => JSON.stringify(node.target)).join(", ");
    return `${result.id} (${result.impact ?? "unknown"}): ${result.help} → ${nodes}`;
  });
}
