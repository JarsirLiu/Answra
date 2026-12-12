/**
 * Interview domain contracts. Neutral voice/media types live in `voice/contracts`
 * and are re-exported here so interview code keeps one import surface.
 * Domain-only types (agent input, reply invalidation) are defined here.
 */
import type { InterviewProfileSeed } from "@answra/shared";
import type { ReplyGeneration, SessionId, TurnId, VoiceDomainEvent } from "../voice/contracts";

export * from "../voice/contracts";

/** intake / rehearsal 共用的单次模型运行输入；opening 只影响模型上下文，不是持久状态。 */
export interface InterviewAgentInput {
  conversationId: string;
  runId: string;
  workspaceRoot: string | null;
  interviewDataRoot: string | null;
  profileSeed: InterviewProfileSeed | null;
  opening: boolean;
  /** 演练/辅助交接给资料整理者的说明；只进入模型请求，不写 transcript。 */
  handoffTask: string | null;
}

/** 领域自己的事件在中立语音事件之上追加回复失效；其余事件由能力层持有。 */
export type InterviewDomainEvent =
  | VoiceDomainEvent
  | {
      type: "reply-invalidated";
      sessionId: SessionId;
      turnId: TurnId;
      generation: ReplyGeneration;
      reason: "new-interviewer-speech" | "newer-turn" | "session-stopped";
    };
