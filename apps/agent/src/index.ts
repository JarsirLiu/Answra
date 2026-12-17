/// <reference path="./types/pdfjs-dist-worker.d.ts" />
/// <reference path="./types/word-extractor.d.ts" />

/**
 * @answra/agent 公共入口：desktop 的 worker 只从这里导入。
 *
 * 目录分层（按领域切分，新增领域平行加目录，减少并行开发的改动冲突）：
 *   host.ts                 Conversation/Interview worker composition root and command routing
 *   composition.ts          跨客户端组装入口（CLI 等使用，不经 worker transport）
 *   bots/                   Bot 注册中心：身份、prompt/policy 与 Bot 工厂（general/coding）
 *   coding/                 CLI 编码领域：单 Bot 会话用例与宿主装配，Bot 定义来自 bots/coding
 *   worker/protocol.ts      worker 线协议（与 desktop main 之间的唯一契约）
 *   core/transcript/ 共享 transcript、快照恢复游标与仓储
 *   core/tool/            跨领域工具契约、静态注册表、执行器与通用工具
 *   conversation/turn/    对话/答题 application 与模型上下文
 *   interview/             面试媒体 runtime、语音管线与回复 application
 *   conversation/profiles/ Agent 注册的提示词、上下文策略与工具授权
 *
 * Agent 工具在本进程实现；桌面平台能力（读屏/音频采集、键鼠注入、窗口）由 desktop
 * 适配。该包不依赖 Electron 与 React，worker transport 由宿主单独装配。
 */

export { AnswerApplication } from "./answer/application";
export {
  type AnswerAgentHost,
  type AnswerAgentHostOptions,
  type AnswerAgentTransport,
  startAnswerAgentHost,
} from "./answer/host";
export * from "./browser";
export {
  type AgentConnectionClient,
  type AgentConnectionPolicy,
  AgentConnectionSupervisor,
  type AgentWorkerExit,
  type AgentWorkerHost,
  AgentWorkerStartError,
  DEFAULT_AGENT_CONNECTION_POLICY,
} from "./client/connection";
export * from "./computer";
export { ConversationApplication } from "./conversation/application";
export type {
  LazySkillCatalog,
  SkillCatalog,
  SkillRefreshResult,
} from "./core/skill/catalog";
export { createLazySkillCatalog, scanSkills } from "./core/skill/catalog";
export type {
  SkillInfo,
  SkillRoots,
  SkillSourceKind,
} from "./core/skill/contracts";
export { SKILL_CONTENT_MAX_CHARS, SKILL_DESCRIPTION_MAX_CHARS } from "./core/skill/contracts";
export { renderSkillIndex } from "./core/skill/guidance";
export type {
  ConversationMessageCatalog,
  ConversationMessagePage,
  ConversationMessageQuery,
  ConversationSessionCatalog,
  ConversationSessionQuery,
} from "./core/transcript/catalog";
export { MemoryConversationStore } from "./core/transcript/memoryStore";
export { SqliteConversationStore } from "./core/transcript/persistence/sqlite/sqliteConversationStore";
export type {
  ConversationSessionMetadata,
  ConversationSessionSeed,
  ConversationStore,
} from "./core/transcript/store";
export type { AgentHost, AgentHostOptions, AgentTransport } from "./host";
export { startAgentHost } from "./host";
export type {
  ListenMode,
  VoiceInputState,
  VoiceOutputState,
  VoiceState,
  VoiceSurface,
  VoiceTarget,
} from "./voice/contracts";
export { decideEchoGate } from "./voice/echoGate";
export type {
  OfflineRecognizerModule,
  OfflineRecognizerRecipe,
  OfflineRecognizerSession,
  RecognizerAssembly,
  RecognizerSource,
} from "./voice/input/transcription/local/recognizerPort";
export { TEN_VAD_ONSET_THRESHOLD } from "./voice/input/vad/config";
export type { InterviewVadPipelineOptions } from "./voice/input/vad/pipeline";
export { InterviewVadPipeline } from "./voice/input/vad/pipeline";
export type {
  HopVerdict,
  TenVadEngine,
  TenVadHop,
  TenVadSource,
} from "./voice/input/vad/tenVadEngine";
export { createTenVadEngine } from "./voice/input/vad/tenVadEngine";
export { voicePolicyFor } from "./voice/policy";
export { SpeechProjector } from "./voice/projector";
export { type VoiceEchoEvidence, VoiceSession, type VoiceSessionOptions } from "./voice/session";
export type { AgentCommand, AgentFrame, InterviewWorkerEvent } from "./worker/protocol";
