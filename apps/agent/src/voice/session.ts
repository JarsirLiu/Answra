/**
 * 语音会话状态机：持有采集、VAD、ASR、轮次结算与打断代际。
 *
 * 与产品领域无关：结算与取消都经 `VoiceTarget` 端口落到发起采集的领域；
 * 宿主只负责把 worker 命令转发进来、把领域事件投影出去。
 */
import {
  type AudioSegment,
  conversationId as asConversationId,
  sessionId as asSessionId,
  utteranceId as asUtteranceId,
  type SpeechActivityEvent,
  type VoiceDomainEvent,
  type VoiceTarget,
} from "./contracts";
import { InterviewAudioIngress } from "./input/ingress";
import type { RecognizerSource } from "./input/transcription/local/recognizerPort";
import {
  type CloudTranscriptionConfig,
  createTranscriptionProviderSource,
  type TranscriptionProviderSource,
} from "./input/transcription/providerSource";
import { TranscriptionPump } from "./input/transcription/pump";
import { InterviewTurnAssembler } from "./input/turns/assembler";
import {
  CandidateTurnSettler,
  type CandidateTurnSettlerOptions,
  DEFAULT_CANDIDATE_TURN_SETTLE_MS,
  MIN_CANDIDATE_TURN_CHARS,
} from "./input/turns/settler";
import { VAD_MAX_CHUNK_MS, VAD_MAX_CLOUD_CHUNK_MS } from "./input/vad/config";
import { InterviewVadPipeline } from "./input/vad/pipeline";
import type { TenVadSource } from "./input/vad/tenVadEngine";

/** 采集侧回声证据；只参与门控，不进入转录或会话状态。 */
export interface VoiceEchoEvidence {
  readonly echoScore: number;
  readonly micEnergy: number;
  readonly noiseFloor: number;
}

export interface VoiceSessionOptions {
  /** 按会话解析所属领域的 target；采集与结算共享同一条 VAD/ASR/turn 管线。 */
  resolveTarget: (conversationId: string) => VoiceTarget;
  vad: TenVadSource;
  recognizer: RecognizerSource;
  /** 可选的会话级 provider 装配点；缺省从 recognizer 构造本地 source。 */
  providerSource?: TranscriptionProviderSource;
  turnSettler?: CandidateTurnSettlerOptions;
  /**
   * 语音起止观察口（开口打断的输入）。宿主拿到的是持久 `conversationId`，
   * 不是采集 `sessionId`；`echo` 是最近一次采集侧回声证据。
   */
  onSpeechActivity?: (
    event: SpeechActivityEvent,
    conversationId: string | undefined,
    echo: VoiceEchoEvidence | undefined,
  ) => void;
  emit: (event: VoiceDomainEvent) => void;
}

export class VoiceSession {
  private readonly resolveTarget: (conversationId: string) => VoiceTarget;
  private readonly providerSource: TranscriptionProviderSource;
  private readonly emit: (event: VoiceDomainEvent) => void;
  private readonly onSpeechActivity?: (
    event: SpeechActivityEvent,
    conversationId: string | undefined,
    echo: VoiceEchoEvidence | undefined,
  ) => void;
  private readonly audio: InterviewAudioIngress;
  private readonly transcription: TranscriptionPump;
  private readonly vad: InterviewVadPipeline;
  private readonly assembler = new InterviewTurnAssembler();
  private readonly settler: CandidateTurnSettler;
  private readonly conversations = new Map<string, string>();
  /** 每个会话用过的 target；dispose 时逐个收口，避免只停一个领域。 */
  private readonly startedTargets = new Map<string, VoiceTarget>();
  /** 每个采集会话最近一次回声证据：按会话覆盖，不做历史累积。 */
  private readonly echoEvidence = new Map<string, VoiceEchoEvidence>();
  /** 被回声门控判为“自回声”的 utterance；分段在进入转录前直接丢弃。 */
  private readonly suppressedUtterances = new Map<string, Set<string>>();
  /** 每次打断递增；迟到文本按代际丢弃，不补读被打断的半句。 */
  private readonly bargeEpochs = new Map<string, number>();
  private disposed = false;

  constructor(options: VoiceSessionOptions) {
    this.resolveTarget = options.resolveTarget;
    this.providerSource =
      options.providerSource ?? createTranscriptionProviderSource(options.recognizer);
    this.emit = options.emit;
    this.onSpeechActivity = options.onSpeechActivity;
    this.settler = new CandidateTurnSettler(
      options.turnSettler ?? {
        settleMs: DEFAULT_CANDIDATE_TURN_SETTLE_MS,
        minTurnChars: MIN_CANDIDATE_TURN_CHARS,
      },
      {
        onSettled: (turns, text) => {
          const first = turns[0];
          if (first) {
            void this.resolveTarget(first.conversationId).submitUserTurn(
              first.conversationId,
              turns,
              text,
            );
          }
        },
      },
    );
    this.audio = new InterviewAudioIngress({
      emit: this.emit,
      onFrame: (frame) => this.vad.handleFrame(frame),
    });
    this.transcription = new TranscriptionPump({
      emit: (event) => {
        this.emit({ type: "transcript-event", event });
        const turn = this.assembler.accept(event);
        if (!turn) return;
        if (turn.status === "incomplete") {
          // 不完整轮次不会进入对话；留一条不含音频/文本的终端日志，
          // 否则用户看到的现象就是“说了一长段话直接消失”。
          console.warn("[voice-transcription] turn incomplete", {
            sessionId: turn.sessionId,
            turnId: turn.turnId,
            missingChunkIndexes: turn.missingChunkIndexes,
            recognizedChunks: turn.chunks.length,
          });
          this.emit({ type: "turn-incomplete", turn });
          return;
        }
        const text = turn.chunks
          .map((chunk) => chunk.text)
          .join("")
          .trim();
        if (text) this.settler.receive(turn);
      },
    });
    this.vad = new InterviewVadPipeline({
      vad: options.vad,
      failSession: (id, code) => {
        this.assembler.reset(id);
        this.settler.discard(id);
        this.stopTarget(this.conversations.get(id));
        this.conversations.delete(id);
        this.transcription.fail(id);
        this.audio.fail(id, code);
      },
      onSpeechActivity: (event) => {
        this.onSpeechActivity?.(
          event,
          this.conversations.get(event.sessionId),
          this.echoEvidence.get(event.sessionId),
        );
      },
      acceptSegment: (segment) => this.acceptSegment(segment),
      onSegment: (segment) => {
        const conversationId = this.conversations.get(segment.sessionId);
        if (!conversationId) return;
        this.assembler.registerSegment(segment, asConversationId(conversationId));
        this.transcription.handleSegment(segment);
      },
    });
  }

  async start(
    sessionId: string,
    conversationId: string,
    transcription?: CloudTranscriptionConfig,
  ): Promise<void> {
    const target = this.resolveTarget(conversationId);
    // 开麦只确保会话存在并开始采集：开场由显式 begin 触发，不能与用户第一句话抢同一个 Turn。
    await target.prepare(conversationId);
    target.activate();
    this.startedTargets.set(conversationId, target);
    this.conversations.set(sessionId, conversationId);
    this.audio.start(asSessionId(sessionId), asConversationId(conversationId));
    try {
      // 分段上限跟随转录目标：本地引擎逐段同步解码，4.5s 是它的上限；
      // 云端能一次处理更长的语音，切碎只会丢上下文、降低识别准确率。
      await this.vad.start(asSessionId(sessionId), {
        maxChunkMs: transcription === undefined ? VAD_MAX_CHUNK_MS : VAD_MAX_CLOUD_CHUNK_MS,
      });
      this.transcription.start(
        asSessionId(sessionId),
        await this.providerSource.load(transcription),
      );
    } catch (error) {
      this.vad.fail(asSessionId(sessionId));
      this.audio.fail(asSessionId(sessionId), "runtime-failed");
      this.stopTarget(conversationId);
      this.conversations.delete(sessionId);
      throw error;
    }
  }

  captureReady(sessionId: string): boolean {
    return this.audio.captureReady(asSessionId(sessionId));
  }

  captureFailed(sessionId: string): void {
    const id = asSessionId(sessionId);
    this.assembler.reset(id);
    this.settler.discard(id);
    this.stopTarget(this.conversations.get(sessionId));
    this.conversations.delete(sessionId);
    this.vad.fail(id);
    this.transcription.fail(id);
    this.audio.fail(id, "capture-failed");
  }

  acceptFrame(frame: unknown): ReturnType<InterviewAudioIngress["acceptFrame"]> {
    return this.audio.acceptFrame(frame);
  }

  /** 采集侧回声证据：按会话覆盖，只保留最近一个窗口。 */
  acceptInputSignal(signal: {
    sessionId: string;
    echoScore: number;
    micEnergy: number;
    noiseFloor: number;
  }): void {
    if (!this.conversations.has(signal.sessionId)) return;
    this.echoEvidence.set(asSessionId(signal.sessionId), {
      echoScore: signal.echoScore,
      micEnergy: signal.micEnergy,
      noiseFloor: signal.noiseFloor,
    });
  }

  /**
   * 把一段已判定为自回声的 utterance 从输入链路移除。
   * 必须在分段产出后、进入 assembler/transcription 之前生效。
   */
  suppressUtterance(sessionId: string, id: string): void {
    const key = asSessionId(sessionId);
    let set = this.suppressedUtterances.get(key);
    if (set === undefined) {
      set = new Set();
      this.suppressedUtterances.set(key, set);
    }
    set.add(asUtteranceId(id));
  }

  /** 打断发生：递增代际；朗读投影据此丢弃在飞的增量。 */
  noteBarge(conversationId: string): number {
    const epoch = (this.bargeEpochs.get(conversationId) ?? 0) + 1;
    this.bargeEpochs.set(conversationId, epoch);
    return epoch;
  }

  bargeEpochFor(conversationId: string): number {
    return this.bargeEpochs.get(conversationId) ?? 0;
  }

  private acceptSegment(segment: AudioSegment): boolean {
    const suppressed = this.suppressedUtterances.get(segment.sessionId);
    if (suppressed === undefined || !suppressed.has(segment.utteranceId)) return true;
    // 只在这一段收尾时移除标记；continuation 仍要继续丢弃。
    if (segment.boundary === "utterance-end") suppressed.delete(segment.utteranceId);
    return false;
  }

  stop(sessionId: string): void {
    const id = asSessionId(sessionId);
    const conversationId = this.conversations.get(sessionId);
    this.settler.flush(id);
    this.stopTarget(conversationId);
    this.assembler.reset(id);
    this.conversations.delete(sessionId);
    this.echoEvidence.delete(id);
    this.suppressedUtterances.delete(id);
    this.vad.stop(id);
    this.transcription.stop(id);
    this.audio.stop(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.settler.discardAll();
    for (const [conversationId, target] of this.startedTargets) {
      target.stop(conversationId);
    }
    this.startedTargets.clear();
    this.vad.dispose();
    this.transcription.dispose();
  }

  /** 结束采集时只收口发起该会话的领域，不误停其他领域。 */
  private stopTarget(conversationId: string | undefined): void {
    if (conversationId === undefined) return;
    const target = this.startedTargets.get(conversationId);
    this.startedTargets.delete(conversationId);
    target?.stop(conversationId);
  }
}
