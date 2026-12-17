import type {
  AnswerSendCommand,
  ChatSendCommand,
  ConversationImage,
  ConversationModelConfig,
  ConversationSelection,
  ConversationSnapshot,
  InterviewChatRole,
  InterviewInputSignal,
  InterviewPcmFrame,
  InterviewProfileSeed,
  TeamSendCommand,
  TtsSpeakIntent,
} from "@answra/shared";
import type { AsrTranscriptionConfig } from "@answra/shared/asr";
import type {
  BrowserExecuteCommand,
  BrowserExecuteResult,
  ComputerExecuteCommand,
  ComputerExecuteResult,
  LiveFrame,
  SessionFrame,
} from "@answra/shared/schema";
import type { ConversationSessionQuery } from "../core/transcript/catalog";

export interface InterviewWorkerTranscriptChunk {
  utteranceId: string;
  chunkIndex: number;
  startSample: number;
  endSample: number;
  text: string;
}

export interface InterviewWorkerTurn {
  sessionId: string;
  conversationId: string;
  turnId: string;
  version: number;
  status: "provisional" | "committed" | "incomplete";
  chunks: readonly InterviewWorkerTranscriptChunk[];
  missingChunkIndexes: readonly number[];
}

/** Serializable worker DTOs intentionally do not expose Agent domain types. */
export type InterviewWorkerEvent =
  | { type: "session-started"; sessionId: string; conversationId: string }
  | {
      type: "session-state-changed";
      sessionId: string;
      conversationId: string;
      state: "starting" | "listening" | "stopping" | "stopped" | "failed";
    }
  | {
      type: "session-failed";
      sessionId: string;
      conversationId: string;
      code: "capture-failed" | "runtime-failed";
    }
  | { type: "session-stopped"; sessionId: string; conversationId: string }
  | {
      type: "transcript-event";
      event:
        | {
            kind: "partial" | "chunk-final";
            sessionId: string;
            source: "interviewer" | "candidate";
            utteranceId: string;
            chunkIndex: number;
            startSample: number;
            endSample: number;
            revision: number;
            boundary: "utterance-end" | "continuation";
            text: string;
          }
        | {
            kind: "error";
            sessionId: string;
            source: "interviewer" | "candidate";
            utteranceId: string;
            chunkIndex: number;
            startSample: number;
            endSample: number;
            revision: number;
            boundary: "utterance-end" | "continuation";
            code:
              | "invalid-audio"
              | "audio-too-short"
              | "audio-too-long"
              | "queue-full"
              | "timeout"
              | "unauthorized"
              | "provider-unavailable"
              | "provider-error"
              | "cancelled";
            retryable: boolean;
          };
    }
  | {
      type: "turn-started";
      sessionId: string;
      conversationId: string;
      turnId: string;
      version: number;
      startedAtSample: number;
    }
  | { type: "turn-updated"; turn: InterviewWorkerTurn & { status: "provisional" } }
  | { type: "turn-committed"; turn: InterviewWorkerTurn & { status: "committed" } }
  | { type: "turn-incomplete"; turn: InterviewWorkerTurn & { status: "incomplete" } }
  | {
      type: "audio-gap";
      sessionId: string;
      source: "interviewer" | "candidate";
      expectedSequence: number;
      receivedSequence: number;
      expectedStartSample: number;
      receivedStartSample: number;
    }
  | {
      type: "reply-invalidated";
      sessionId: string;
      turnId: string;
      generation: number;
      reason: "new-interviewer-speech" | "newer-turn" | "session-stopped";
    };

/**
 * desktop main ↔ agent worker 的线协议：命令下行、帧上行。
 * 只有这里出现在 utility process 边界上，会话与模型细节留在 src 内部。
 *
 * Agent 通过下行命令接收运行输入和授权上下文；Agent 工具在 Agent 进程内执行。
 * 反向请求只有专用帧：云端访问令牌刷新，浏览器工具调用 desktop 的 CDP 原语，
 * 以及桌面操控工具调用 desktop 的 OS 原语。
 * 反向请求不是通用 RPC：命令集合由各自的共享 schema 冻结。
 */
export type AgentCommand =
  | {
      id: string;
      type: "interview-start";
      sessionId: string;
      conversationId: string;
      /** 语音会触发回复，必须与会话归属一起显式携带；缺省由固定 ID 兜底。 */
      role?: InterviewChatRole;
      /**
       * 云端转录配置，由 desktop main 按会话下发；缺省走本地引擎。
       * 明文 Key 只在 main↔worker 之间传递，不进 renderer / argv / 日志。
       */
      transcription?: AsrTranscriptionConfig;
    }
  | { id: string; type: "interview-capture-ready"; sessionId: string }
  | { id: string; type: "interview-capture-failed"; sessionId: string }
  | { id: string; type: "interview-stop"; sessionId: string }
  /**
   * `voice-*` 是语音能力层的线协议；`interview-*` 保留为兼容别名，
   * 两者在 host 里落到同一个 VoiceSession，不再维护第二套采集语义。
   */
  | {
      id: string;
      type: "voice-start";
      sessionId: string;
      conversationId: string;
      role?: InterviewChatRole;
      transcription?: AsrTranscriptionConfig;
    }
  | { id: string; type: "voice-capture-ready"; sessionId: string }
  | { id: string; type: "voice-capture-failed"; sessionId: string }
  | { id: string; type: "voice-stop"; sessionId: string }
  /** 面试历史按显式角色查持久化的 `sessions.mode`，不与另一个子模式混列。 */
  | {
      id: string;
      type: "interview-session-list";
      role: InterviewChatRole;
      cursor?: string;
      limit?: number;
    }
  /** 删除前由 Agent 校验 scope 与持久化模式，渲染层只提供最终确认。 */
  | {
      id: string;
      type: "interview-session-delete";
      conversationId: string;
      role: InterviewChatRole;
    }
  /** High-frequency audio frames are one-way to avoid a worker response per frame. */
  | { type: "interview-audio-frame"; frame: InterviewPcmFrame }
  | { type: "voice-audio-frame"; frame: InterviewPcmFrame }
  /** 采集侧回声证据；只用于打断门控，不产生响应帧、不进入 transcript。 */
  | { type: "interview-input-signal"; signal: InterviewInputSignal }
  | { type: "voice-input-signal"; signal: InterviewInputSignal }
  | { id: string; type: "configure"; config: ConversationModelConfig }
  | { id: string; type: "workspace-context"; root: string | null }
  | {
      id: string;
      type: "interview-context";
      root: string | null;
      seed: InterviewProfileSeed;
      /** 面试引导是否走完；未完成时演练/辅助打开只恢复空会话，等用户发消息。 */
      profileReady: boolean;
    }
  | { id: string; type: "interview-message"; conversationId: string; text: string }
  | { id: string; type: "interview-snapshot"; conversationId: string }
  | { id: string; type: "interview-rehearsal-open"; conversationId: string }
  | { id: string; type: "interview-rehearsal-begin"; conversationId: string; handoff?: string }
  | { id: string; type: "interview-assist-open"; conversationId: string }
  | { id: string; type: "interview-assist-message"; conversationId: string; text: string }
  | { id: string; type: "interview-assist-snapshot"; conversationId: string }
  | {
      id: string;
      type: "interview-new-conversation";
      conversationId: string;
      role: InterviewChatRole;
    }
  | {
      id: string;
      type: "interview-clear-conversation";
      conversationId: string;
      role: InterviewChatRole;
    }
  | { id: string; type: "interview-intake-open"; conversationId: string }
  | {
      id: string;
      type: "interview-intake-message";
      conversationId: string;
      text: string;
      images: readonly ConversationImage[];
    }
  | { id: string; type: "interview-intake-snapshot"; conversationId: string }
  /** 演练/辅助交接：intake 下一次打开时把说明作为 model-only 开场上下文。 */
  | {
      id: string;
      type: "interview-intake-handoff";
      conversationId: string;
      summary: string;
    }
  | ({ id: string; type: "chat-send"; accessToken: string } & ChatSendCommand)
  | ({ id: string; type: "team-send"; accessToken: string } & TeamSendCommand)
  | ({ id: string; type: "answer-send"; accessToken: string } & AnswerSendCommand)
  /** 宿主对 `token-request` 的回答：`accessToken` 与 `error` 二者必居其一。 */
  | { id: string; type: "token"; accessToken?: string; error?: string }
  /**
   * 宿主对 `browser-execute` 的回答。只承载浏览器平台原语的结果，
   * 不是通用反向 RPC：工具语义与校验都在 agent 进程。
   */
  | { id: string; type: "browser-execute-result"; result: BrowserExecuteResult }
  /**
   * 宿主对 `computer-execute` 的回答。只承载桌面平台原语的观察/结果，
   * 不是通用反向 RPC：工具语义与校验都在 agent 进程。
   */
  | { id: string; type: "computer-execute-result"; result: ComputerExecuteResult }
  | { id: string; type: "snapshot"; conversationId: string }
  | { id: string; type: "bot-list" }
  | { id: string; type: "session-list"; query?: ConversationSessionQuery }
  | { id: string; type: "session-delete"; conversationId: string }
  /** 按 durable `seq` 读取可重放事实帧；会话、面试、Coding 与 Answer 共用。 */
  | { id: string; type: "read-frames"; conversationId: string; afterSeq: number }
  | {
      id: string;
      type: "create-conversation";
      conversationId: string;
      selection?: ConversationSelection;
    }
  | { id: string; type: "create-answer-conversation"; conversationId: string }
  | { id: string; type: "clear-conversation"; conversationId: string }
  | {
      id: string;
      type: "compact-conversation";
      conversationId: string;
      accessToken: string;
      instructions?: string;
    }
  | { id: string; type: "append-user-message"; conversationId: string; text: string }
  /** 取消指定 Turn；会话/面试/Coding/Answer 共用同一形状，面试带显式角色。 */
  | {
      id: string;
      type: "cancel-turn";
      conversationId: string;
      turnId: string;
      role?: InterviewChatRole;
    }
  | { id: string; type: "wait-queue"; conversationId: string; queueId: string }
  | { id: string; type: "wait-queue-start"; conversationId: string; queueId: string }
  | { id: string; type: "queue-position"; conversationId: string; queueId: string }
  /** 就绪探测：宿主在启动后确认 worker 能处理命令，连接域据此进入 connected。 */
  | { id: string; type: "ping" }
  | { id: string; type: "shutdown" };

export type AgentFrame =
  | { version: 1; type: "response"; id: string; ok: true; value?: unknown }
  | { version: 1; type: "response"; id: string; ok: false; error: string }
  /** durable 事实帧：可重放、带会话内连续 `seq`。 */
  | { version: 1; type: "session-frame"; frame: SessionFrame }
  /** live 增量帧：不可重放，丢失只影响瞬时观感。 */
  | { version: 1; type: "live-frame"; frame: LiveFrame }
  | { version: 1; type: "conversation-snapshot"; snapshot: ConversationSnapshot }
  /** Worker DTOs cross to desktop-main for projection into renderer contracts. */
  | { version: 1; type: "interview-event"; event: InterviewWorkerEvent }
  /** 语音能力层的领域中立事件帧；desktop 与 `interview-event` 同样投影。 */
  | { version: 1; type: "voice-event"; event: InterviewWorkerEvent }
  /** A batch acknowledgment releases a bounded number of renderer audio frames. */
  | { version: 1; type: "voice-audio-credit"; sessionId: string; count: number }
  /** 演练回复的可朗读文本增量；切句与合成归桌面宿主，agent 不持凭证。 */
  | ({ version: 1; type: "tts-speak" } & TtsSpeakIntent)
  /**
   * 开口打断：按会话停掉合成与播放。
   * 即使上一条回复的文字已经收口，也可能仍有音频在合成或排队，单靠 message 级 abort 停不住。
   */
  | { version: 1; type: "tts-stop"; conversationId: string }
  /** A batch acknowledgment releases a bounded number of renderer audio frames. */
  | { version: 1; type: "interview-audio-credit"; sessionId: string; count: number }
  /**
   * Bot 提交阶段交接请求后的阶段事件；desktop 据此切换阶段。
   * reason 用字面量而不是复用领域类型：这是跨进程线协议，不暴露领域实现。
   */
  | {
      version: 1;
      type: "interview-stage";
      stage: "profile-review";
      conversationId: string;
      reason: "interview-ended" | "user-requested" | "blocked-by-gap";
      summary: string;
    }
  /** 资料整理者请求直接开始演练；renderer 收到后走与按钮相同的显式开始路径。 */
  | {
      version: 1;
      type: "interview-stage";
      stage: "rehearsal";
      conversationId: string;
      summary: string;
    }
  /** 反向请求：云端调用收到 401 时，请宿主换一次新的访问令牌。 */
  | { version: 1; type: "token-request"; id: string; forceRefresh: boolean }
  /**
   * 浏览器工具的窄反向请求：只带四种命令 DTO，desktop 执行 CDP 原语后回
   * `browser-execute-result`。禁止把任意 CDP 方法或脚本塞进这里。
   */
  | { version: 1; type: "browser-execute"; id: string; command: BrowserExecuteCommand }
  /**
   * 桌面操控工具的窄反向请求：只带共享 schema 冻结的桌面命令 DTO，desktop
   * 执行 OS 原语后回 `computer-execute-result`。禁止传任意脚本或 shell 命令。
   */
  | { version: 1; type: "computer-execute"; id: string; command: ComputerExecuteCommand }
  /**
   * 工具侧取消/超时/关闭时撤销同 id 的桌面命令：desktop 必须中止排队或当前动作，
   * 且在取消后不再向系统注入新的输入。不是可重试请求，不产生单独响应帧。
   */
  | { version: 1; type: "computer-execute-cancel"; id: string };
