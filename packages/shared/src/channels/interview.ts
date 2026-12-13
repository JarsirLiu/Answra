import type { ConversationSessionPage, ConversationSnapshot } from "../schema";
import type { ConversationImage } from "./conversation";

/** 面试采集、音频流和回答状态的 IPC 频道和载荷契约。 */
export const InterviewChannels = {
  Start: "answra:interview:start",
  Message: "answra:interview:message",
  Snapshot: "answra:interview:snapshot",
  RehearsalOpen: "answra:interview:rehearsal-open",
  /** 用户显式开始演练：建立会话并启动开场，只由麦克风或「开始面试演练」触发。 */
  RehearsalBegin: "answra:interview:rehearsal-begin",
  AssistOpen: "answra:interview:assist-open",
  AssistMessage: "answra:interview:assist-message",
  AssistSnapshot: "answra:interview:assist-snapshot",
  Stop: "answra:interview:stop",
  IntakeOpen: "answra:interview:intake-open",
  IntakeMessage: "answra:interview:intake-message",
  IntakeSnapshot: "answra:interview:intake-snapshot",
  CaptureReady: "answra:interview:capture-ready",
  CaptureFailed: "answra:interview:capture-failed",
  AudioFrame: "answra:interview:audio-frame",
  AudioCredit: "answra:interview:audio-credit",
  /** 采集侧回声证据：只用于 agent 打断门控，不进入 transcript。 */
  InputSignal: "answra:interview:input-signal",
  Change: "answra:interview:change",
  OnboardingGetState: "answra:interview:onboarding-get-state",
  OnboardingPickResume: "answra:interview:onboarding-pick-resume",
  OnboardingImportResume: "answra:interview:onboarding-import-resume",
  OnboardingUpdate: "answra:interview:onboarding-update",
  OnboardingAddProject: "answra:interview:onboarding-add-project",
  OnboardingComplete: "answra:interview:onboarding-complete",
  OnboardingSkip: "answra:interview:onboarding-skip",
  OnboardingReopen: "answra:interview:onboarding-reopen",
  RehearsalStart: "answra:interview:rehearsal-start",
  /** 新建可在界面进入的面试会话；角色由请求显式给出，不靠 ID 推断。 */
  NewConversation: "answra:interview:new-conversation",
  /** 清空当前面试会话消息，保留 ID 与 scope。 */
  ClearConversation: "answra:interview:clear-conversation",
  /** 按显式角色列出演练/辅助历史；两个子模式不混列。 */
  ListSessions: "answra:interview:list-sessions",
  /** 删除一条历史面试会话；角色与 scope 由 Agent 侧校验。 */
  DeleteSession: "answra:interview:delete-session",
  /** 主进程改写阶段后推送的最新引导状态；renderer 只订阅，不自行推演。 */
  OnboardingChanged: "answra:interview:onboarding-changed",
  /** Agent 判断用户要直接开始演练后，主进程推给 renderer 的阶段请求。 */
  StageRequest: "answra:interview:stage-request",
} as const;

/** Bounds audio frames in flight while the Agent processes them in batches. */
export const INTERVIEW_AUDIO_CREDIT_WINDOW = 10;
export const INTERVIEW_AUDIO_CREDIT_BATCH = 5;

export type InterviewSpeaker = "interviewer" | "user";
export type InterviewAudioSource = "interviewer" | "candidate";
export type InterviewState = "connecting" | "listening" | "thinking" | "stopped" | "error";
/** 可在面试面板内新建会话的两个子模式；制作分身保持固定会话，不在此列。 */
export type InterviewChatRole = "rehearsal" | "assist";

/**
 * 面试会话的存储模式。比界面角色多一个 `intake`，用于让制作分身也有显式归属。
 * 持久化层存字符串，新增模式不需要迁移；这里只收口当前已知取值。
 */
export type InterviewSessionMode = InterviewChatRole | "intake";

/** Bot 提交阶段交接说明的上限；工具、IPC 与 agent 线协议共用同一约束。 */
export const INTERVIEW_HANDOFF_MAX_CHARS = 2_000;

/**
 * 主进程推给 renderer 的阶段请求。renderer 只负责执行「开始演练」这一显式动作，
 * 不解析模型输出，也不自行推演阶段。
 */
export type InterviewStageRequest = { stage: "rehearsal"; summary: string };

export type InterviewChange =
  | { sessionId: string; type: "state"; state: InterviewState; message?: string }
  | {
      sessionId: string;
      type: "transcript";
      speaker: InterviewSpeaker;
      utteranceId: string;
      chunkIndex: number;
      text: string;
      final: boolean;
      turnEnd: boolean;
      timestamp: number;
    }
  | { sessionId: string; type: "answer-start"; questionId: string; question: string }
  | { sessionId: string; type: "answer"; questionId: string; text: string }
  | { sessionId: string; type: "answer-ignored"; questionId: string }
  | { sessionId: string; type: "answer-stale"; questionId: string };

export const INTERVIEW_ONBOARDING_STEPS = ["resume", "projects", "ready"] as const;
export type InterviewOnboardingStep = (typeof INTERVIEW_ONBOARDING_STEPS)[number];

export const INTERVIEW_ONBOARDING_STATUSES = ["pending", "completed", "skipped"] as const;
export type InterviewOnboardingStatus = (typeof INTERVIEW_ONBOARDING_STATUSES)[number];

export const INTERVIEW_ONBOARDING_STATE_VERSION = 2;
/** Agent 维护的画像文件；desktop 只在首次引导完成时创建，之后由 AI 读写。 */
export const INTERVIEW_PROFILE_FILE = "profile.xml";
export const INTERVIEW_PROFILE_VERSION = 1;
export const INTERVIEW_RESUME_TEXT_MAX_CHARS = 200_000;
export const INTERVIEW_RESUME_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const INTERVIEW_RESUME_FILE_NAME_MAX_LENGTH = 200;
export const INTERVIEW_RESUME_PATH_MAX_LENGTH = 1_024;
export const INTERVIEW_PROJECTS_MAX = 20;
export const INTERVIEW_PROJECT_ID_MAX_LENGTH = 160;
export const INTERVIEW_PROJECT_NAME_MAX_LENGTH = 120;
export const INTERVIEW_PROJECT_LOCATION_MAX_LENGTH = 1_024;
export const INTERVIEW_PROJECT_SUMMARY_MAX_LENGTH = 500;
export const INTERVIEW_TARGET_ROLE_MAX_LENGTH = 120;

/** 用户手动录入的项目；AI 制作画像时按 location 读取代码。 */
export interface InterviewOnboardingProject {
  id: string;
  name: string;
  /** 本地路径或仓库地址；缺省表示 AI 只能从简历正文里找。 */
  location?: string;
  summary?: string;
}

export interface InterviewOnboardingResume {
  id: string;
  fileName: string;
  /** 原生文件框选出的绝对路径；AI 直接读取，不复制正文。 */
  sourcePath: string;
}

export interface InterviewOnboardingState {
  version: typeof INTERVIEW_ONBOARDING_STATE_VERSION;
  status: InterviewOnboardingStatus;
  step: InterviewOnboardingStep;
  resume: InterviewOnboardingResume | null;
  projects: InterviewOnboardingProject[];
  selectedProjectIds: string[];
  targetRole: string;
  /** 用户最近一次显式点击「开始面试演练」的时间；null 表示仍停在制作分身阶段。 */
  rehearsalStartedAt: string | null;
  updatedAt: string;
}

/** 引导交给 Agent 的只读种子；画像由 Agent 维护，种子只用于首次创建或感知用户最近的修改。 */
export interface InterviewProfileSeed {
  targetRole: string;
  resume: InterviewOnboardingResume | null;
  projects: InterviewOnboardingProject[];
  updatedAt: string;
}

export function emptyInterviewProfileSeed(): InterviewProfileSeed {
  return { targetRole: "", resume: null, projects: [], updatedAt: "" };
}

/** intake 打开结果：已有 transcript 时只返回快照；空会话会启动一次开场回复。 */
export interface InterviewIntakeOpenResult {
  snapshot: ConversationSnapshot;
  runId?: string;
}

/** 演练/辅助打开结果：已有 transcript 时只返回快照；空会话可启动一次开场回复。 */
export interface InterviewChatOpenResult {
  snapshot: ConversationSnapshot;
  turnId?: string;
}

/** Renderer may only change draft fields; importing a resume and finalizing stay separate. */
export interface InterviewOnboardingPatch {
  step?: InterviewOnboardingStep;
  selectedProjectIds?: string[];
  targetRole?: string;
}

export interface InterviewResumePickResult {
  cancelled: boolean;
  state: InterviewOnboardingState;
}

export interface InterviewResumeImportRequest {
  fileName?: string;
  text: string;
}

export interface InterviewProjectAddRequest {
  name: string;
  location?: string;
  summary?: string;
}

export function isInterviewOnboardingStep(value: unknown): value is InterviewOnboardingStep {
  return (
    typeof value === "string" && (INTERVIEW_ONBOARDING_STEPS as readonly string[]).includes(value)
  );
}

export function isInterviewOnboardingStatus(value: unknown): value is InterviewOnboardingStatus {
  return (
    typeof value === "string" &&
    (INTERVIEW_ONBOARDING_STATUSES as readonly string[]).includes(value)
  );
}

/** 只校验会话 ID 的形状；领域归属始终由请求里的显式角色决定。 */
export function isInterviewConversationId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 128 && /^[\w.:-]+$/.test(value)
  );
}

export function isInterviewChatRole(value: unknown): value is InterviewChatRole {
  return value === "rehearsal" || value === "assist";
}

/** Binary PCM IPC DTO. Provider and Agent domain types do not cross into shared. */
export interface InterviewPcmFrame {
  sessionId: string;
  source: InterviewAudioSource;
  sequence: number;
  startSample: number;
  sampleRate: 16_000;
  channels: 1;
  encoding: "pcm_s16le";
  pcm: Uint8Array;
}

/**
 * 采集侧回声证据：worklet 用「麦克风 + TTS 参考」估算当前麦克风能量里有多少
 * 只是 AI 自己的声音。只用于 agent 的打断门控，不写 transcript、不进 ASR。
 *
 * `echoScore` 与 `noiseFloor` 都是 0..1 的归一化值，设备增益已被估算吸收；
 * 不要求宿主或用户配置扬声器音量。
 */
export interface InterviewInputSignal {
  sessionId: string;
  /** 当前窗口麦克风能量中被播放参考解释掉的比例（0..1）。 */
  echoScore: number;
  /** 当前窗口麦克风 RMS（0..1）。 */
  micEnergy: number;
  /** 无播放时的底噪 RMS（0..1）；用于区分 AEC 残留与真实近端语音。 */
  noiseFloor: number;
}

export interface InterviewChannelMap {
  [InterviewChannels.Start]: {
    request: { conversationId: string; role?: InterviewChatRole };
    response: { sessionId: string };
  };
  [InterviewChannels.Message]: {
    request: { conversationId: string; text: string };
    response: { runId: string; snapshot: ConversationSnapshot };
  };
  [InterviewChannels.Snapshot]: {
    request: { conversationId?: string };
    response: ConversationSnapshot;
  };
  [InterviewChannels.RehearsalOpen]: {
    request: { conversationId?: string };
    response: InterviewChatOpenResult;
  };
  [InterviewChannels.RehearsalBegin]: {
    request: { conversationId?: string };
    response: InterviewChatOpenResult;
  };
  [InterviewChannels.AssistOpen]: {
    request: { conversationId?: string };
    response: InterviewChatOpenResult;
  };
  [InterviewChannels.AssistMessage]: {
    request: { text: string; conversationId?: string };
    response: { turnId: string; snapshot: ConversationSnapshot };
  };
  [InterviewChannels.AssistSnapshot]: {
    request: { conversationId?: string };
    response: ConversationSnapshot;
  };
  [InterviewChannels.Stop]: { request: { sessionId: string }; response: undefined };
  [InterviewChannels.IntakeOpen]: {
    request: undefined;
    response: InterviewIntakeOpenResult;
  };
  [InterviewChannels.IntakeMessage]: {
    request: { text: string; images: ConversationImage[] };
    response: { runId: string; snapshot: ConversationSnapshot };
  };
  [InterviewChannels.IntakeSnapshot]: {
    request: undefined;
    response: ConversationSnapshot;
  };
  [InterviewChannels.CaptureReady]: { request: { sessionId: string }; response: undefined };
  [InterviewChannels.CaptureFailed]: { request: { sessionId: string }; response: undefined };
  [InterviewChannels.AudioFrame]: { request: InterviewPcmFrame; response: undefined };
  [InterviewChannels.AudioCredit]: {
    request: { sessionId: string; count: number };
    response: undefined;
  };
  [InterviewChannels.InputSignal]: {
    request: InterviewInputSignal;
    response: undefined;
  };
  [InterviewChannels.Change]: { request: undefined; response: undefined };
  [InterviewChannels.OnboardingGetState]: {
    request: undefined;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.OnboardingPickResume]: {
    request: undefined;
    response: InterviewResumePickResult;
  };
  [InterviewChannels.OnboardingImportResume]: {
    request: InterviewResumeImportRequest;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.OnboardingUpdate]: {
    request: InterviewOnboardingPatch;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.OnboardingAddProject]: {
    request: InterviewProjectAddRequest;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.OnboardingComplete]: {
    request: undefined;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.OnboardingSkip]: {
    request: undefined;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.OnboardingReopen]: {
    request: undefined;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.RehearsalStart]: {
    request: undefined;
    response: InterviewOnboardingState;
  };
  [InterviewChannels.NewConversation]: {
    request: { conversationId: string; role: InterviewChatRole };
    response: InterviewChatOpenResult;
  };
  [InterviewChannels.ClearConversation]: {
    request: { conversationId: string; role: InterviewChatRole };
    response: ConversationSnapshot;
  };
  [InterviewChannels.ListSessions]: {
    request: { role: InterviewChatRole; cursor?: string; limit?: number };
    response: ConversationSessionPage;
  };
  [InterviewChannels.DeleteSession]: {
    request: { conversationId: string; role: InterviewChatRole };
    response: undefined;
  };
  [InterviewChannels.OnboardingChanged]: {
    request: undefined;
    response: undefined;
  };
}

export const ActiveExamConversationId = "active-exam-conversation";
export const ActiveChatConversationId = "active-chat-conversation";
export const ActiveInterviewConversationId = "active-interview-conversation";
export const ActiveInterviewAssistConversationId = "interview-assist";
export const ActiveInterviewIntakeConversationId = "interview-intake";
