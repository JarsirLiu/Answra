/** Bot 注册中心：统一工厂接口与依赖注入。 */
import type { AgentRuntime } from "../core/agent/runtime";
import type { InstructionLoader } from "../core/instruction";
import type { SkillCatalog } from "../core/skill/catalog";
import type { ToolRegistry } from "../core/tool";
import type { ContextTranscript } from "../core/transcript/contextTranscript";
import type { ConversationStore } from "../core/transcript/store";
import { type CodingBot, createCodingBot } from "./coding/bot";
import type { ConversationAgentProfile } from "./general/agent";
import { type ConversationBot, createGeneralBot } from "./general/bot";

export interface BotFactoryDeps {
  agentRuntime: AgentRuntime;
  store: ConversationStore;
  /** 条目化上下文读取面；摘要与尾段只从条目切分。 */
  transcript: ContextTranscript;
  tools: ToolRegistry;
  skills?: SkillCatalog;
  instructions?: InstructionLoader;
  /** 宿主注入浏览器等能力时使用的 profile；缺省由 Bot 工厂回落到 `general-chat`。 */
  profile?: ConversationAgentProfile;
}

export function createGeneralConversationBot(deps: BotFactoryDeps): ConversationBot {
  return createGeneralBot(deps);
}

export type { CodingBot, ConversationBot };
export { createCodingBot };
