/** HTML → Markdown：保留标题、链接、列表、代码与表格结构；不执行脚本，不给不可信 href 生成链接。 */
import { parseDocument } from "htmlparser2";

type HtmlNode = ReturnType<typeof parseDocument>["children"][number];
type HtmlElement = Extract<HtmlNode, { attribs: Record<string, string> }>;

const SKIPPED_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "object",
  "embed",
  "svg",
  "head",
  "template",
  "meta",
  "link",
]);
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "figure",
  "figcaption",
  "form",
  "fieldset",
  "dl",
  "dt",
  "dd",
]);
const UNSAFE_URL = /^(?:javascript|data|vbscript|file):/iu;
const MAX_RENDER_DEPTH = 64;
const MAX_QUOTE_DEPTH = 8;

interface RenderContext {
  readonly baseUrl: string | undefined;
  readonly depth: number;
  readonly quoteDepth: number;
  /** 渲染期工作预算（UTF-16 码元）；模型可见长度由调用方按码点精确截断。 */
  readonly budget: { remaining: number };
  /** 同一张页面里的重复图片只输出一次，避免跟踪像素与图标挤占预算。 */
  readonly seenImages: Set<string>;
}

function isElement(node: HtmlNode): node is HtmlElement {
  return node.type === "tag" || node.type === "script" || node.type === "style";
}

function escapeMarkdown(value: string): string {
  return value
    .replace(/([\\`*_[\]<>~])/gu, "\\$1")
    .replace(/^(\s*)(#{1,6}|[-+]|\d+\.)(\s)/u, "$1\\$2$3");
}

function rawText(nodes: readonly HtmlNode[]): string {
  let result = "";
  for (const node of nodes) {
    if (node.type === "text") result += node.data;
    else if (isElement(node) && !SKIPPED_TAGS.has(node.name)) result += rawText(node.children);
  }
  return result;
}

function fenceFor(content: string, marker: string): string {
  let fence = marker.repeat(3);
  while (content.includes(fence)) fence += marker;
  return fence;
}

/** 截断到给定 UTF-16 码元数且不切开代理对。 */
function truncateToUnits(value: string, units: number): string {
  if (value.length <= units) return value;
  let end = units;
  const last = value.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/** 由产出方记账，避免父子节点重复扣减同一段文本。 */
function charge(value: string, context: RenderContext): string {
  const remaining = context.budget.remaining;
  if (remaining <= 0 || value.length === 0) return "";
  if (value.length <= remaining) {
    context.budget.remaining -= value.length;
    return value;
  }
  context.budget.remaining = 0;
  return truncateToUnits(value, remaining);
}

/** 相对链接按最终 URL 解析；危险协议不生成链接，只保留锚文本。 */
function safeUrl(value: string | undefined, baseUrl: string | undefined): string | undefined {
  const raw = value?.trim();
  if (raw === undefined || raw.length === 0 || UNSAFE_URL.test(raw)) return undefined;
  let resolved = raw;
  if (baseUrl !== undefined) {
    try {
      resolved = new URL(raw, baseUrl).toString();
    } catch {
      return undefined;
    }
  }
  return resolved.replace(/[\\()]/gu, "\\$&").replace(/\s+/gu, "%20");
}

/**
 * 找 <base href>：htmlparser2 通常把它放进 <html><head>，畸形页面可能直接在根或 body。
 * 只扫顶层到 head/body 的直接子节点，不二次解析 HTML，开销与顶层节点数线性。
 */
function findBaseHref(document: ReturnType<typeof parseDocument>): string | undefined {
  let roots: readonly HtmlNode[] = document.children;
  const html = roots.find((node) => isElement(node) && node.name === "html");
  if (html !== undefined && isElement(html)) roots = html.children;

  for (const node of roots) {
    if (!isElement(node)) continue;
    if (node.name === "base") {
      const href = node.attribs.href?.trim();
      if (href) return href;
    }
    if (node.name === "head" || node.name === "body") {
      for (const nested of node.children) {
        if (!isElement(nested) || nested.name !== "base") continue;
        const href = nested.attribs.href?.trim();
        if (href) return href;
      }
    }
  }
  return undefined;
}

/** <base href> 按页面 URL 解析，只接受 http(s)；其余一律回退页面 URL。 */
function resolveBaseUrl(
  baseHref: string | undefined,
  fallback: string | undefined,
): string | undefined {
  if (baseHref === undefined || baseHref.length === 0) return fallback;
  try {
    const resolved = new URL(baseHref, fallback);
    return resolved.protocol === "http:" || resolved.protocol === "https:"
      ? resolved.toString()
      : fallback;
  } catch {
    return fallback;
  }
}

function isHidden(element: HtmlElement): boolean {
  return (
    SKIPPED_TAGS.has(element.name) ||
    element.attribs.hidden !== undefined ||
    element.attribs["aria-hidden"] === "true"
  );
}

function renderText(node: Extract<HtmlNode, { type: "text" }>, context: RenderContext): string {
  const value = node.data.replace(/\s+/gu, " ");
  return /^\s*$/u.test(value) ? "" : charge(escapeMarkdown(value), context);
}

function renderLink(element: HtmlElement, context: RenderContext): string {
  // 卡片式链接里常有块级子元素；CommonMark 的 link label 不能跨空行，先压成单行。
  const label = renderChildren(element.children, context).replace(/\n+/gu, " ").trim();
  const href = safeUrl(element.attribs.href, context.baseUrl);
  if (href === undefined || label.length === 0) return label;
  const title = element.attribs.title?.replace(/[\r\n"]/gu, " ").trim();
  return `[${label}](${href}${title ? ` "${title}"` : ""})`;
}

function renderCode(element: HtmlElement, context: RenderContext): string {
  const raw = rawText(element.children);
  const fence = fenceFor(raw, "`");
  const padding = raw.startsWith("`") || raw.endsWith("`") ? " " : "";
  return charge(`${fence}${padding}${raw}${padding}${fence}`, context);
}

function renderPre(element: HtmlElement, context: RenderContext): string {
  const code = element.children.find(
    (child): child is HtmlElement => isElement(child) && child.name === "code",
  );
  const raw = rawText(code === undefined ? element.children : code.children)
    .replace(/^\r?\n/u, "")
    .replace(/\r?\n$/u, "");
  const language = /language-([\w+-]+)/iu.exec(code?.attribs.class ?? "")?.[1] ?? "";
  const fence = fenceFor(raw, "`");
  return charge(`\n\n${fence}${language}\n${raw}\n${fence}\n\n`, context);
}

function renderList(element: HtmlElement, context: RenderContext): string {
  const ordered = element.name === "ol";
  let index = Number.parseInt(element.attribs.start ?? "1", 10) || 1;
  const items: string[] = [];
  for (const child of element.children) {
    if (!isElement(child) || child.name !== "li") continue;
    const explicit = Number.parseInt(child.attribs.value ?? "", 10);
    const marker = ordered ? `${explicit || index}.` : "-";
    if (ordered) index = explicit || index + 1;
    const content = renderChildren(child.children, context).trim();
    const [first = "", ...rest] = content.split("\n");
    const indent = " ".repeat(marker.length + 1);
    items.push(
      [
        `${marker} ${first}`,
        ...rest.map((line) => (line.length === 0 ? line : `${indent}${line}`)),
      ].join("\n"),
    );
  }
  return items.length === 0 ? "" : `\n\n${items.join("\n")}\n\n`;
}

function renderQuote(element: HtmlElement, context: RenderContext): string {
  const inner = renderChildren(element.children, {
    ...context,
    depth: context.depth + 1,
    quoteDepth: Math.min(context.quoteDepth + 1, MAX_QUOTE_DEPTH),
  }).trim();
  const prefix = "> ".repeat(context.quoteDepth + 1);
  return `\n\n${inner
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n")}\n\n`;
}

/** 只有规整表格才转 Markdown；colspan/rowspan 或列数不齐会让列错位，退回逐行 " | " 文本。 */
function renderTable(element: HtmlElement, context: RenderContext): string {
  const rows: string[][] = [];
  let fallback = false;
  for (const child of element.children) {
    if (!isElement(child) || child.name !== "tr") continue;
    const cells = child.children.filter(
      (cell): cell is HtmlElement => isElement(cell) && (cell.name === "th" || cell.name === "td"),
    );
    if (
      cells.some(
        (cell) => Number(cell.attribs.colspan ?? 1) > 1 || Number(cell.attribs.rowspan ?? 1) > 1,
      )
    ) {
      fallback = true;
    }
    rows.push(
      cells.map((cell) =>
        renderChildren(cell.children, context).replace(/\n+/gu, " ").replace(/\|/gu, "\\|").trim(),
      ),
    );
  }
  const [header, ...body] = rows;
  if (header === undefined) return "";
  if (fallback || header.length === 0 || rows.some((row) => row.length !== header.length)) {
    const lines = rows.map((cells) => cells.join(" | ").trim()).filter((line) => line.length > 0);
    return lines.length === 0 ? "" : `\n\n${lines.join("\n")}\n\n`;
  }
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return `\n\n${[line(header), line(header.map(() => "---")), ...body.map(line)].join("\n")}\n\n`;
}

function renderElement(element: HtmlElement, context: RenderContext): string {
  if (context.depth > MAX_RENDER_DEPTH || isHidden(element)) return "";
  if (element.name === "details" && element.attribs.open === undefined) {
    const summary = element.children.filter(
      (child): child is HtmlElement => isElement(child) && child.name === "summary",
    );
    return renderChildren(summary, { ...context, depth: context.depth + 1 });
  }
  const children = (): string =>
    renderChildren(element.children, { ...context, depth: context.depth + 1 });
  switch (element.name) {
    case "a":
      return renderLink(element, context);
    case "img": {
      const alt = escapeMarkdown(element.attribs.alt ?? "");
      const src = safeUrl(element.attribs.src, context.baseUrl);
      if (src === undefined) return alt;
      const key = `${src}\u0000${alt}`;
      if (context.seenImages.has(key)) return "";
      context.seenImages.add(key);
      return `![${alt}](${src})`;
    }
    case "code":
      return renderCode(element, context);
    case "pre":
      return renderPre(element, context);
    case "br":
      return "\n";
    case "hr":
      return "\n\n---\n\n";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const level = Number(element.name[1] ?? 1);
      return `\n\n${"#".repeat(level)} ${children().trim()}\n\n`;
    }
    case "strong":
    case "b": {
      const inner = children();
      return inner.length === 0 ? "" : `**${inner}**`;
    }
    case "em":
    case "i": {
      const inner = children();
      return inner.length === 0 ? "" : `*${inner}*`;
    }
    case "s":
    case "strike":
    case "del": {
      const inner = children();
      return inner.length === 0 ? "" : `~~${inner}~~`;
    }
    case "blockquote":
      return renderQuote(element, context);
    case "ul":
    case "ol":
      return renderList(element, context);
    case "table":
      return renderTable(element, context);
    default:
      return BLOCK_TAGS.has(element.name) ? `\n\n${children()}\n\n` : children();
  }
}

function renderNode(node: HtmlNode, context: RenderContext): string {
  if (context.depth > MAX_RENDER_DEPTH || context.budget.remaining <= 0) return "";
  if (node.type === "text") return renderText(node, context);
  if (isElement(node)) return renderElement(node, context);
  return "";
}

function renderChildren(nodes: readonly HtmlNode[], context: RenderContext): string {
  return nodes.map((node) => renderNode(node, context)).join("");
}

function normalizeMarkdown(value: string): string {
  return value
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * 把 HTML 转成模型可读的 Markdown；baseUrl 用于解析相对链接。
 * maxChars 只约束渲染工作量（UTF-16 码元），模型可见长度由调用方按码点精确截断。
 */
export function htmlToMarkdown(html: string, baseUrl?: string, maxChars?: number): string {
  const document = parseDocument(html, {
    decodeEntities: true,
    lowerCaseTags: true,
    lowerCaseAttributeNames: true,
  });
  const effectiveBase = resolveBaseUrl(findBaseHref(document), baseUrl);
  return normalizeMarkdown(
    renderChildren(document.children, {
      baseUrl: effectiveBase,
      depth: 0,
      quoteDepth: 0,
      budget: { remaining: maxChars === undefined ? Number.POSITIVE_INFINITY : maxChars },
      seenImages: new Set(),
    }),
  );
}
