/** 资料整理者唯一的“开始演练”交接工具：只提交请求，不切阶段、不建会话。 */

import { INTERVIEW_HANDOFF_MAX_CHARS } from "@answra/shared";
import type { JSONSchema7 } from "ai";
import { defineTool, type ToolHandlerFailure, toolId } from "../../core/tool";
import type { InterviewRehearsalRequests } from "./rehearsalRequests";

export const INTERVIEW_REHEARSAL_REQUEST_TOOL_ID = toolId("interview.request-rehearsal");
/** 对模型暴露的名字不能带点号：provider 只接受 [a-zA-Z0-9_-]。 */
export const INTERVIEW_REHEARSAL_REQUEST_TOOL_NAME = "interview_request_rehearsal";

interface RehearsalRequestInput {
  focus?: string;
}

interface RehearsalRequestOutput {
  accepted: true;
  focus: string;
}

const REHEARSAL_REQUEST_TOOL_DESCRIPTION = [
  "用户明确要求直接开始面试演练时，结束资料整理并交给面试演练官。",
  "",
  "只在以下情况调用：",
  "1. 用户这一轮明确说想开始面试、开始演练、直接练一场；",
  "2. 资料已经足够开始一场面试，或用户表示先不补资料。",
  "",
  "禁止在用户只是了解流程、犹豫、或还在补充资料时调用；不要替用户决定结束资料整理。",
  "调用后本轮结束时会切到演练并新建会话；不要再提问，用一句话说明开始演练。",
].join("\n");

const REHEARSAL_REQUEST_INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    focus: {
      type: "string",
      maxLength: INTERVIEW_HANDOFF_MAX_CHARS,
      description: "用户想先聊或重点练的方向；没提就留空。不要复述整段对话。",
    },
  },
  additionalProperties: false,
};

const REHEARSAL_REQUEST_MODEL_CONTENT =
  "已提交开始演练请求。本轮结束后会切到面试演练；请用一句话说明开始，不要再提问。";

export function createInterviewRehearsalRequestTool(requests: InterviewRehearsalRequests) {
  return defineTool<RehearsalRequestInput, RehearsalRequestOutput>({
    id: INTERVIEW_REHEARSAL_REQUEST_TOOL_ID,
    metadata: {
      name: INTERVIEW_REHEARSAL_REQUEST_TOOL_NAME,
      description: REHEARSAL_REQUEST_TOOL_DESCRIPTION,
      readOnly: false,
      destructive: false,
      concurrentSafe: false,
      sideEffectScope: "userInteraction",
      timeoutMs: 5_000,
    },
    inputSchema: REHEARSAL_REQUEST_INPUT_SCHEMA,
    handler: async (input, context) => recordRequest(requests, context.sessionId, input),
    formatModelContent: () => REHEARSAL_REQUEST_MODEL_CONTENT,
  });
}

function recordRequest(
  requests: InterviewRehearsalRequests,
  sessionId: string,
  input: RehearsalRequestInput,
): RehearsalRequestOutput | ToolHandlerFailure {
  const focus = input.focus?.trim() ?? "";
  if (focus.length > INTERVIEW_HANDOFF_MAX_CHARS) {
    return { ok: false, code: "invalid-input", message: "交接说明过长" };
  }
  requests.record(sessionId, { focus });
  return { accepted: true, focus };
}
