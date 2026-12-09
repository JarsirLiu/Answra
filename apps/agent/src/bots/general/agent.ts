/** General conversation Agent 定义：组装对话 profile、transcript 上下文和授权工具集。 */
import type { ConversationSendRequest } from "@answra/shared";
import {
  buildEnvironmentSystemContext,
  readRuntimeEnvironment,
} from "../../conversation/turn/environmentContext";
import { buildModelMessages } from "../../conversation/turn/modelMessages";
import { buildWorkspaceSystemContext } from "../../conversation/turn/workspaceContext";
import type {
  AgentDefinition,
  AgentId,
  BotDiscovery,
  BotIdentity,
  BotTurnResult,
} from "../../core/agent/definition";
import { agentId } from "../../core/agent/definition";
import { createToolStepLimit } from "../../core/agent/toolStepLimit";
import type { InstructionLoader } from "../../core/instruction";
import { createInstructionIndex, withInstructionNotice } from "../../core/instruction";
import type { SkillCatalog } from "../../core/skill/catalog";
import { renderSkillIndex } from "../../core/skill/guidance";
import type { ToolRegistry } from "../../core/tool";
import { SKILL_TOOL_ID } from "../../core/tool/ids";
import type { ContextTranscript } from "../../core/transcript/contextTranscript";
import type { ConversationStore } from "../../core/transcript/store";
import { CHAT_PROFILES, type ChatProfile } from "./profile";

export type ConversationAgentProfile = ChatProfile;

export const CONVERSATION_TEAM_ID = "conversation";
export const GENERAL_AGENT_ID = agentId("conversation.general");

export const GENERAL_IDENTITY: BotIdentity = {
  name: "通用助手",
  role: "general",
  responsibility: "处理通用对话、文件读写、检索与代码修改。",
  owns: ["conversation"],
};

export const GENERAL_DISCOVERY: BotDiscovery = {
  visibleTo: { kind: "team", teamId: CONVERSATION_TEAM_ID },
};

export interface ConversationAgentInput {
  conversationId: string;
  runId: string;
  request: ConversationSendRequest;
  profile: ConversationAgentProfile;
  workspaceRoot: string | null;
  /** 当前发言 Bot；用于按 author/audience 投影历史和交接消息。 */
  viewerAgentId?: string;
  /** 当前会话可见 Bot 的展示名，交接消息按来源名渲染。 */
  agentNames?: ReadonlyMap<string, string>;
}

export interface ConversationAgentOptions {
  store: ConversationStore;
  /** 条目化上下文读取面；摘要与尾段只从条目切分。 */
  transcript: ContextTranscript;
  tools: ToolRegistry;
  id?: AgentId;
  identity?: BotIdentity;
  discovery?: BotDiscovery;
  profile?: ConversationAgentProfile;
  /** 会话级 skill 目录；缺省表示本会话没有可用 skill。 */
  skills?: SkillCatalog;
  /** AGENTS.md 索引加载器；缺省只索引当前工作区。 */
  instructions?: InstructionLoader;
  /** 测试或结构化输出实现注入；缺省视为普通回复。 */
  result?: (input: ConversationAgentInput, runId: string) => Promise<BotTurnResult | undefined>;
}

export function createAgentDefinition({
  store,
  transcript,
  tools,
  id = GENERAL_AGENT_ID,
  identity = GENERAL_IDENTITY,
  discovery = GENERAL_DISCOVERY,
  profile = CHAT_PROFILES["general-chat"],
  skills,
  instructions = createInstructionIndex(),
  result,
}: ConversationAgentOptions): AgentDefinition<ConversationAgentInput> {
  return {
    id,
    identity,
    discovery,
    modelRoute: "chat",
    ...(result ? { result } : {}),
    async prepare(input, signal, emitter) {
      const activeProfile = input.profile ?? profile;
      const messages = await buildModelMessages({
        conversationId: input.conversationId,
        request: input.request,
        includeHistory: activeProfile.includeHistory,
        store,
        transcript,
        ...(input.viewerAgentId ? { viewerAgentId: input.viewerAgentId } : {}),
        ...(input.agentNames ? { agentNames: input.agentNames } : {}),
      });
      const instructionIndex = await instructions.load(input.workspaceRoot);
      const authorizedToolIds = skills
        ? [...activeProfile.tools, SKILL_TOOL_ID]
        : activeProfile.tools;
      const toolSet =
        authorizedToolIds.length === 0
          ? undefined
          : tools.authorize(
              {
                tools: authorizedToolIds,
                ...(activeProfile.optionalGroups === undefined
                  ? {}
                  : { optionalGroups: activeProfile.optionalGroups }),
              },
              {
                signal,
                workspaceRoot: input.workspaceRoot,
                runId: input.runId,
                sessionId: input.conversationId,
                ...(emitter ? { onToolOutput: emitter.toolOutput } : {}),
              },
            );
      const skillIndex = skills ? renderSkillIndex(skills.list()) : "";
      const system = toolSet
        ? [
            activeProfile.systemPrompt,
            buildEnvironmentSystemContext(readRuntimeEnvironment()),
            buildWorkspaceSystemContext(input.workspaceRoot),
            ...(instructionIndex.system ? [instructionIndex.system] : []),
            ...(skillIndex ? [skillIndex] : []),
          ].join("\n\n")
        : activeProfile.systemPrompt;
      return {
        system,
        messages: toolSet ? withInstructionNotice(messages, instructionIndex.changed) : messages,
        ...(toolSet ? { tools: toolSet, ...createToolStepLimit() } : {}),
      };
    },
  };
}
