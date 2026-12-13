/**
 * OpenAI 兼容 `/models` 响应的纯解析：只认 `data[].id`，去空、去重并按字典序排序。
 *
 * 不做 HTTP、不读配置、不缓存；形状不符返回 `undefined`，由各宿主翻译成自己的
 * 错误文案（桌面主进程与 CLI 的请求适配器各不相同）。
 */
export function parseModelIds(payload: unknown): string[] | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return undefined;
  const ids = new Set<string>();
  for (const entry of payload.data) {
    if (!isRecord(entry) || typeof entry.id !== "string") return undefined;
    const id = entry.id.trim();
    if (id !== "") ids.add(id);
  }
  return [...ids].sort((left, right) => left.localeCompare(right));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
