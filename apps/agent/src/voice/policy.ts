/**
 * 语音交互策略表：只声明“某个领域在语音里允许做什么”，不持有任何状态。
 *
 * 打断时机必须显式选择，不能靠会话 ID 或领域前缀猜：辅助在 turn 结算后才取消，
 * 演练与普通对话在用户开口时打断，会议只监听。策略是唯一判据，执行仍由各领域
 * 自己的 Application 完成。
 */

/** 会接入语音能力的产品表面；`intake` 是口语对话，和演练一样会朗读回复。 */
export type VoiceSurface = "rehearsal" | "assist" | "intake" | "conversation" | "meeting";

/** 用户开口时取消当前回复的时机。 */
export type VoiceBargeInMode =
  /** 语音起点确认后立刻取消。 */
  | "onset"
  /** 等这一轮语音结算后再取消（辅助的现有语义）。 */
  | "settled"
  /** 从不让语音打断回复。 */
  | "off";

export interface VoicePolicy {
  /** 语音轮结算后是否自动请求回复。 */
  readonly autoReply: boolean;
  /** 用户开口时何时取消当前回复。 */
  readonly bargeIn: VoiceBargeInMode;
  /** 取消回复时是否同时中止模型 Turn（false 只停朗读）。 */
  readonly cancelReply: boolean;
  /** 是否把 assistant 正文增量朗读出来。 */
  readonly speakReplies: boolean;
  /** 是否存在“播放与采集同时进行”，需要回声门控。 */
  readonly echoGate: boolean;
}

const POLICIES: Readonly<Record<VoiceSurface, VoicePolicy>> = {
  rehearsal: {
    autoReply: true,
    bargeIn: "onset",
    cancelReply: true,
    speakReplies: true,
    echoGate: true,
  },
  conversation: {
    autoReply: true,
    bargeIn: "onset",
    cancelReply: true,
    speakReplies: true,
    echoGate: true,
  },
  assist: {
    autoReply: true,
    bargeIn: "settled",
    cancelReply: true,
    speakReplies: false,
    echoGate: false,
  },
  intake: {
    autoReply: true,
    bargeIn: "onset",
    cancelReply: true,
    speakReplies: true,
    echoGate: true,
  },
  meeting: {
    autoReply: false,
    bargeIn: "off",
    cancelReply: false,
    speakReplies: false,
    echoGate: true,
  },
};

export function voicePolicyFor(surface: VoiceSurface): VoicePolicy {
  return POLICIES[surface];
}
