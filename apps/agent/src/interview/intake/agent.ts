/** 面试资料整理 Agent：读取简历/项目并维护画像；开场只影响模型输入，不写 user 消息。 */
import { agentId } from "../../core/agent/definition";
import { createInterviewAgent } from "../agentFactory";
import type { InterviewAgentInput } from "../contracts";
import {
  INTERVIEW_INTAKE_OPENING_PROMPT,
  INTERVIEW_INTAKE_SYSTEM_PROMPT,
  INTERVIEW_INTAKE_TOOLS,
  interviewIntakeHandoffPrompt,
} from "./profile";

export type InterviewIntakeInput = InterviewAgentInput;

export const INTERVIEW_INTAKE_AGENT_ID = agentId("interview.intake");

export const createInterviewIntakeAgent = createInterviewAgent({
  id: INTERVIEW_INTAKE_AGENT_ID,
  identity: {
    name: "面试分身",
    role: "intake",
    responsibility: "通过对话了解候选人经历，把确认的事实整理成画像。",
    owns: ["interview-intake"],
  },
  systemPrompt: INTERVIEW_INTAKE_SYSTEM_PROMPT,
  tools: INTERVIEW_INTAKE_TOOLS,
  openingPrompt: INTERVIEW_INTAKE_OPENING_PROMPT,
  handoffPrompt: interviewIntakeHandoffPrompt,
});
