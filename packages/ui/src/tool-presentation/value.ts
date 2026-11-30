/** Narrow guards and path helpers for unknown tool payloads. */
import { clipDetailText, TOOL_JSON_MAX_CHARS } from "./limits";

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

export function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((entry): entry is string => typeof entry === "string");
  return strings.length === value.length ? strings : undefined;
}

export function safeJson(value: unknown): string | undefined {
  try {
    const serialized = JSON.stringify(value, null, 2);
    return serialized === undefined ? undefined : serialized;
  } catch {
    return undefined;
  }
}

/** Safe, bounded text for fallback details; never throws on circular payloads. */
export function formatToolValue(value: unknown): string {
  if (typeof value === "string") return clipDetailText(value).text;
  const serialized = safeJson(value);
  if (serialized !== undefined) {
    return clipDetailText(serialized.slice(0, TOOL_JSON_MAX_CHARS)).text;
  }
  return String(value);
}

export function fileName(path: string): string {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf("/");
  return index === -1 ? normalized : normalized.slice(index + 1);
}

export function directoryName(path: string): string | undefined {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return undefined;
  return normalized.slice(0, index);
}

export function firstLine(value: string): string {
  const line = value.split(/\r?\n/).find((entry) => entry.trim().length > 0);
  return (line ?? value).trim();
}

const BYTES_PER_UNIT = 1_024;
const MILLISECONDS_PER_SECOND = 1_000;
const BYTE_UNITS = ["KB", "MB", "GB"] as const;

/** WebFetch 结果行用的体积文案；不足 1KB 时保留原始字节数。 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 bytes";
  if (bytes < BYTES_PER_UNIT) return `${Math.floor(bytes)} bytes`;
  let value = bytes / BYTES_PER_UNIT;
  let unit = 0;
  while (value >= BYTES_PER_UNIT && unit < BYTE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${rounded.toFixed(rounded % 1 === 0 ? 0 : 1)}${BYTE_UNITS[unit]}`;
}

/** WebSearch 结果行用的耗时文案；没有真实来源时调用方不传，不显示占位值。 */
export function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "0ms";
  if (durationMs >= MILLISECONDS_PER_SECOND)
    return `${Math.round(durationMs / MILLISECONDS_PER_SECOND)}s`;
  return `${Math.round(durationMs)}ms`;
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/u, "");
}
