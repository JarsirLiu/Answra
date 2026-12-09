/** Conversation Bot 装配入口；新增 Bot 时在这里注册，不修改会话编排。 */

import type { ConversationAgentProfile } from "../../bots/general/agent";
import { type ConversationBot, createGeneralConversationBot } from "../../bots/registry";
import type { AgentRuntime } from "../../core/agent/runtime";
import type { InstructionLoader } from "../../core/instruction";
import type { SkillCatalog } from "../../core/skill/catalog";
import type { ToolRegistry } from "../../core/tool";
import type { ContextTranscript } from "../../core/transcript/contextTranscript";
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
  transcript,
  tools,
  skills,
  instructions,
  profile,
}: {
  agentRuntime: AgentRuntime;
  store: ConversationStore;
  /** 条目化上下文读取面；摘要与尾段只从条目切分。 */
  transcript: ContextTranscript;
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
      transcript,
      tools,
      ...(profile === undefined ? {} : { profile }),
      ...(skills ? { skills } : {}),
      ...(instructions ? { instructions } : {}),
    }),
  ];
}
