/** Conversation Bot 装配入口；新增 Bot 时在这里注册，不修改会话编排。 */

import type { ConversationAgentProfile } from "../../bots/general/agent";
import { type ConversationBot, createGeneralConversationBot } from "../../bots/registry";
import type { AgentRuntime } from "../../core/agent/runtime";
import type { InstructionLoader } from "../../core/instruction";
import type { SkillCatalog } from "../../core/skill/catalog";
import type { ToolRegistry } from "../../core/tool";
import type { ConversationStore } from "../../core/transcript/store";

export {
  GENERAL_AGENT_ID as CONVERSATION_AGENT_ID,
  GENERAL_DISCOVERY,
  GENERAL_IDENTITY,
} from "../../bots/general/agent";
export type { ConversationBot } from "../../bots/general/bot";
export {
  type ConversationBotOptions,
  createGeneralBot as createConversationBot,
} from "../../bots/general/bot";
export type { ConversationBotCatalog } from "./types";

export function createConversationBots({
  agentRuntime,
  store,
  tools,
  skills,
  instructions,
  profile,
}: {
  agentRuntime: AgentRuntime;
  store: ConversationStore;
  tools: ToolRegistry;
  skills?: SkillCatalog;
  instructions?: InstructionLoader;
  /** 宿主注入浏览器工具时才传带 Browser* 授权的 profile；缺省保持普通 Chat。 */
  profile?: ConversationAgentProfile;
}): readonly ConversationBot[] {
  return [
    createGeneralConversationBot({
      agentRuntime,
      store,
      tools,
      ...(skills ? { skills } : {}),
      ...(instructions ? { instructions } : {}),
      ...(profile === undefined ? {} : { profile }),
    }),
  ];
}
