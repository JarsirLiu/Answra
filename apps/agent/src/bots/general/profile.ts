/** 通用聊天 profile 的类型与静态注册表；不接受 renderer 动态注入策略。 */
import { type ToolId, toolId } from "../../core/tool";
import {
  BROWSER_JS_TOOL_ID,
  COMPUTER_ACT_TOOL_ID,
  COMPUTER_APP_TOOL_ID,
  COMPUTER_GUIDE_TOOL_ID,
  COMPUTER_OBSERVE_TOOL_ID,
  MCP_TOOL_GROUP_ID,
} from "../../core/tool/ids";

export interface ChatProfile {
  systemPrompt: string;
  includeHistory: boolean;
  tools: readonly ToolId[];
  /** 运行期才发现的组；为空不算授权配置错误。 */
  optionalGroups?: readonly ToolId[];
}

export const CHAT_PROFILES = {
  "general-chat": {
    systemPrompt: [
      "你是 Answra 的通用 AI 助手。",
      "根据完整对话上下文回答用户当前问题，保持自然、清晰，并在需要时追问澄清。",
      "涉及文件或目录内容时，先查看实际内容再回答；不要根据文件名或印象猜测。优先使用当前工作区。",
    ].join("\n"),
    includeHistory: true,
    tools: [
      toolId("workspace.read"),
      toolId("workspace.glob"),
      toolId("workspace.grep"),
      toolId("workspace.edit"),
      toolId("workspace.run-command"),
      toolId("web.search"),
      toolId("web.fetch"),
      MCP_TOOL_GROUP_ID,
    ],
    optionalGroups: [MCP_TOOL_GROUP_ID],
  },
} as const satisfies Record<string, ChatProfile>;

export interface GeneralChatCapabilities {
  readonly browser?: boolean;
  readonly computer?: boolean;
}

/**
 * 按宿主静态能力标志组合通用聊天 profile：工具 id 必须与 host 注册的条目一致，
 * 否则 `ToolRegistry.authorize` 会 fail-fast。无额外能力时直接复用静态基础 profile。
 */
export function composeGeneralChatProfile(capabilities: GeneralChatCapabilities = {}): ChatProfile {
  const base = CHAT_PROFILES["general-chat"];
  const extras: ToolId[] = [];
  if (capabilities.browser === true) extras.push(BROWSER_JS_TOOL_ID);
  if (capabilities.computer === true) {
    extras.push(
      COMPUTER_OBSERVE_TOOL_ID,
      COMPUTER_ACT_TOOL_ID,
      COMPUTER_APP_TOOL_ID,
      COMPUTER_GUIDE_TOOL_ID,
    );
  }
  if (extras.length === 0) return base;
  return {
    systemPrompt: base.systemPrompt,
    includeHistory: base.includeHistory,
    tools: [...base.tools, ...extras],
    optionalGroups: base.optionalGroups,
  };
}

/** 宿主注入浏览器工具时的既有单能力组合。 */
export const BROWSER_CHAT_PROFILE: ChatProfile = composeGeneralChatProfile({ browser: true });

export type ChatProfileId = keyof typeof CHAT_PROFILES;
