/** 轻量实体/空白工具函数与搜索结果格式化；不引入解析依赖，也不执行页面脚本。 */

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  copy: "©",
  reg: "®",
  trade: "™",
};

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/giu, (match, hex, dec, name) => {
    if (hex !== undefined) return codePoint(Number.parseInt(hex, 16));
    if (dec !== undefined) return codePoint(Number.parseInt(dec, 10));
    const decoded = HTML_ENTITIES[name.toLowerCase()];
    return decoded ?? match;
  });
}

function codePoint(value: number): string {
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    value > 0x10ffff ||
    (value >= 0xd800 && value <= 0xdfff)
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(value);
}

export function normalizeText(value: string): string {
  return value
    .split(/\r?\n/u)
    .map((line) => line.replace(/[ \t\u00a0]+/gu, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

export interface WebSearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  /** 搜索结果自带的发布时间；没有时不输出。 */
  readonly published?: string;
}

/** 模型可见的搜索结果：编号 + Markdown 链接 + 摘要，不返回原始 HTML。 */
export function formatSearchResults(query: string, hits: readonly WebSearchHit[]): string {
  if (hits.length === 0) {
    return `未找到与「${query}」相关的搜索结果，请换关键词重试。`;
  }
  const body = hits
    .map((hit, index) => {
      const published = hit.published === undefined ? "" : `\n  发布时间：${hit.published}`;
      const snippet = hit.snippet.length === 0 ? "" : `\n  ${hit.snippet}`;
      return `${index + 1}. [${hit.title}](${hit.url})${published}${snippet}`;
    })
    .join("\n");
  return `搜索「${query}」（${hits.length} 条）：\n${body}`;
}
