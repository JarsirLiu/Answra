/**
 * 面试领域的语音接入点：把中立 `VoiceTarget` 端口落到 InterviewApplication。
 * 这里不持有采集、VAD、ASR 或 TTS；那些都属于语音能力层。
 */
import type { InterviewApplication } from "../../interview/application";
import type { CommittedInterviewTurn, VoiceSurface, VoiceTarget } from "../contracts";

export class InterviewVoiceTarget implements VoiceTarget {
  constructor(
    private readonly application: InterviewApplication,
    readonly surface: VoiceSurface,
  ) {}

  async prepare(conversationId: string): Promise<void> {
    await this.application.createConversation(conversationId);
  }

  activate(): void {
    this.application.start();
  }

  submitUserTurn(
    conversationId: string,
    turns: readonly CommittedInterviewTurn[],
    text: string,
  ): Promise<void> {
    return this.application.turnSettled(conversationId, turns, text);
  }

  cancelReply(conversationId: string): boolean {
    return this.application.interruptReply(conversationId);
  }

  stop(): void {
    void this.application.stop();
  }
}
