/**
 * server 定义的规范化指纹：用于判断重载时是否需要重建连接。
 *
 * 只比较内容，不比较对象引用；键顺序与省略的 undefined 字段都不影响结果，
 * 否则每次读盘都会得到「看起来变了」的新对象，把连接全部重置。
 */
import type { McpServerDefinition } from "@answra/shared/schema";

export function mcpServerDefinitionKey(server: McpServerDefinition): string {
  return stableStringify(server);
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}
