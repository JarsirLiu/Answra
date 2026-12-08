/**
 * 已知对话供应商的端点补充：把端点要求投影成非 secret headers 与会话头。
 *
 * 匹配规则跨宿主共用；User-Agent 由宿主传入（CLI 与桌面版本不同）。
 * 会话头只声明名称，具体值由 Agent 每次请求用 conversationId 填充。
 *
 * shared 的编译目标没有 DOM/Node 类型，这里不能用全局 `URL` 做归一化。
 */
import type { ConversationCapabilityEndpoint } from "../channels/conversation";

/** OpenCode Go 要求每个对话带稳定会话 ID，用于路由与提示缓存。 */
export const OPENCODE_GO_SESSION_HEADER = "x-opencode-session";

/**
 * Go 订阅与按量付费的 base URL 不同；只有 `/go/` 路径需要会话头。
 *
 * 锚定到主机名与路径，避免把 `opencode.ai.example.com` 之类的地址误判为官方端点。
 */
const OPENCODE_GO_ENDPOINT_RE = /^https?:\/\/opencode\.ai(?::\d+)?\/(?:inference|zen)\/go\//i;

export function isOpenCodeGoEndpoint(baseUrl: string): boolean {
  return OPENCODE_GO_ENDPOINT_RE.test(baseUrl.trim());
}

export interface ChatProviderProfileOptions {
  /** 宿主自己的 User-Agent；缺省时保留请求里的默认值。 */
  readonly userAgent?: string;
}

/** 只给匹配的端点补字段；调用方显式声明的 headers / sessionHeader 优先。 */
export function withChatProviderProfile(
  endpoint: ConversationCapabilityEndpoint,
  options: ChatProviderProfileOptions = {},
): ConversationCapabilityEndpoint {
  if (!isOpenCodeGoEndpoint(endpoint.baseUrl)) return endpoint;
  const headers = {
    ...(options.userAgent === undefined ? {} : { "User-Agent": options.userAgent }),
    ...endpoint.headers,
  };
  // 空白 sessionHeader 等于没声明：Agent 侧按 trim 后空串处理、不发会话头，
  // 这里若原样保留就会让 Go 端点缺头被拒，所以同样按缺省补上。
  const declaredSessionHeader =
    endpoint.sessionHeader !== undefined && endpoint.sessionHeader.trim() !== ""
      ? endpoint.sessionHeader
      : undefined;
  return {
    ...endpoint,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    sessionHeader: declaredSessionHeader ?? OPENCODE_GO_SESSION_HEADER,
  };
}
