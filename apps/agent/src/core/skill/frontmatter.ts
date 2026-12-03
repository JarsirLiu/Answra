/**
 * SKILL.md 的 frontmatter 头解析。
 *
 * 只消费 `name` / `description`，但**不对结构设限**：嵌套映射（如 `metadata`）、
 * 列表、块标量与未知键都可以原样存在，第三方 skill（飞书系列等）不需要改写。
 * 结构解析交给 `yaml`；YAML 解析失败时退回逐行读取顶层 `key: value`，
 * 避免未加引号的冒号让整个 skill 从索引里消失。
 */

import { parse as parseYaml } from "yaml";

export interface SkillFrontmatter {
  readonly name: string | undefined;
  readonly description: string | undefined;
}

export interface ParsedSkillDocument {
  readonly frontmatter: SkillFrontmatter;
  readonly content: string;
}

const DELIMITER = "---";
const TOP_LEVEL_KEY_PATTERN = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/;
const BLOCK_SCALAR_PATTERN = /^[|>][+-]?$/;

/**
 * 解析失败返回 `undefined`：没有 frontmatter 或分隔符不闭合。
 * frontmatter 内部结构宽松处理，不因单个字段的写法丢整份 skill。
 */
export function parseSkillDocument(text: string): ParsedSkillDocument | undefined {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  if (lines[0]?.trim() !== DELIMITER) return undefined;

  const closingIndex = lines.findIndex((line, index) => index > 0 && line.trim() === DELIMITER);
  if (closingIndex < 0) return undefined;

  return {
    frontmatter: parseHeader(lines.slice(1, closingIndex)),
    content: lines
      .slice(closingIndex + 1)
      .join("\n")
      .trim(),
  };
}

function parseHeader(lines: readonly string[]): SkillFrontmatter {
  return parseYamlHeader(lines.join("\n")) ?? parseLooseHeader(lines);
}

/** `failsafe` schema 把标量保留为字符串，`version: 1.0` 不会被转成数字或日期。 */
function parseYamlHeader(source: string): SkillFrontmatter | undefined {
  let data: unknown;
  try {
    data = parseYaml(source, { schema: "failsafe" });
  } catch {
    return undefined;
  }
  if (data === null || data === undefined) return EMPTY_FRONTMATTER;
  if (typeof data !== "object" || Array.isArray(data)) return undefined;

  const record = data as Record<string, unknown>;
  return {
    name: scalarToString(record.name),
    description: scalarToString(record.description),
  };
}

/** YAML 写坏时的兜底：只认顶层 `key: value`，缩进行属于上一个键，直接忽略。 */
function parseLooseHeader(lines: readonly string[]): SkillFrontmatter {
  let name: string | undefined;
  let description: string | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (/^\s/.test(line)) continue;

    const match = TOP_LEVEL_KEY_PATTERN.exec(line);
    if (!match) continue;
    const key = match[1];
    if (key !== "name" && key !== "description") continue;

    const raw = (match[2] ?? "").trim();
    const value = BLOCK_SCALAR_PATTERN.test(raw)
      ? readBlockScalar(lines, index, raw)
      : unquote(raw);
    if (key === "name") name = value;
    else description = value;
  }

  return { name: emptyToUndefined(name), description: emptyToUndefined(description) };
}

function readBlockScalar(lines: readonly string[], startIndex: number, indicator: string): string {
  const folded = indicator.startsWith(">");
  const collected: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      collected.push("");
      continue;
    }
    if (!/^\s/.test(line)) break;
    collected.push(line.trim());
  }
  while (collected.at(-1) === "") collected.pop();
  return folded ? collected.join(" ").replace(/\s+/g, " ").trim() : collected.join("\n").trim();
}

function scalarToString(value: unknown): string | undefined {
  if (typeof value === "string") return emptyToUndefined(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** 去掉成对引号；转义不在本实现范围内，交给 YAML 主路径处理。 */
function unquote(value: string): string {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if ((quote === '"' || quote === "'") && trimmed.length >= 2 && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

const EMPTY_FRONTMATTER: SkillFrontmatter = { name: undefined, description: undefined };
