/** Coding Agent 定义：组装独立 prompt、transcript 上下文、skill 索引和编码工具授权。 */
import type { ConversationSendRequest } from "@answra/shared";
import {
  buildCodingEnvironmentContext,
  buildCodingMessages,
  buildCodingWorkspaceContext,
} from "../../coding/context";
import type { AgentDefinition, BotDiscovery, BotIdentity } from "../../core/agent/definition";
import { agentId } from "../../core/agent/definition";
import type { InstructionLoader } from "../../core/instruction";
import { createInstructionIndex, withInstructionNotice } from "../../core/instruction";
import type { SkillCatalog } from "../../core/skill/catalog";
import { renderSkillIndex } from "../../core/skill/guidance";
import type { ToolRegistry } from "../../core/tool";
import { SKILL_TOOL_ID } from "../../core/tool/ids";
import type { ContextTranscript } from "../../core/transcript/contextTranscript";
import type { ConversationStore } from "../../core/transcript/store";
import type { CodingPolicy } from "./policy";

export const CODING_AGENT_ID = agentId("coding.engineer");

export const CODING_IDENTITY: BotIdentity = {
  name: "Coding 助手",
  role: "engineer",
  responsibility: "在命令行中读取、修改和验证工作区代码。",
  owns: ["coding", "workspace"],
};

export const CODING_DISCOVERY: BotDiscovery = {
  visibleTo: { kind: "bots", agentIds: [] },
};

export interface CodingAgentInput {
  conversationId: string;
  runId: string;
  request: ConversationSendRequest;
  policy: CodingPolicy;
  workspaceRoot: string | null;
}

export function createAgentDefinition({
  store,
  transcript,
  tools,
  skills,
  instructions = createInstructionIndex(),
}: {
  store: ConversationStore;
  /** 条目化上下文读取面；摘要与尾段只从条目切分。 */
  transcript: ContextTranscript;
  tools: ToolRegistry;
  /** 会话级 skill 目录；缺省表示本会话没有可用 skill。 */
  skills?: SkillCatalog;
  /** AGENTS.md 索引加载器；缺省只索引当前工作区。 */
  instructions?: InstructionLoader;
}): AgentDefinition<CodingAgentInput> {
  return {
    id: CODING_AGENT_ID,
    identity: CODING_IDENTITY,
    discovery: CODING_DISCOVERY,
    modelRoute: "chat",
    async prepare(input, signal, emitter) {
      const messages = await buildCodingMessages({
        conversationId: input.conversationId,
        request: input.request,
        includeHistory: input.policy.includeHistory,
        store,
        transcript,
      });
      const instructionIndex = await instructions.load(input.workspaceRoot);
      const authorizedToolIds = skills
        ? [...input.policy.tools, SKILL_TOOL_ID]
        : input.policy.tools;
      const toolSet =
        authorizedToolIds.length === 0
          ? undefined
          : tools.authorize(
              {
                tools: authorizedToolIds,
                ...(input.policy.optionalGroups === undefined
                  ? {}
                  : { optionalGroups: input.policy.optionalGroups }),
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
            input.policy.systemPrompt,
            buildCodingEnvironmentContext(),
            buildCodingWorkspaceContext(input.workspaceRoot),
            ...(instructionIndex.system ? [instructionIndex.system] : []),
            ...(skillIndex ? [skillIndex] : []),
          ].join("\n\n")
        : input.policy.systemPrompt;
      return {
        system,
        messages: toolSet ? withInstructionNotice(messages, instructionIndex.changed) : messages,
        // 编码任务是长任务，没有天然步数上限；不装 `createToolStepLimit`，
        // 不因工具步数强制模型收尾。上下文预算、工具单次输出上限与用户取消
        // 仍是兜底，但都不限制一个 Turn 能走多少步。
        ...(toolSet ? { tools: toolSet } : {}),
      };
    },
  };
}
