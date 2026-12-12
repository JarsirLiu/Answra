import { randomUUID } from "node:crypto";
import {
  INTERVIEW_AUDIO_CREDIT_WINDOW,
  type InterviewChatRole,
  type InterviewInputSignal,
  type InterviewPcmFrame,
} from "@answra/shared";
import type { AgentService } from "../agent/agentService";

interface ActiveCapture {
  sessionId: string;
  conversationId: string;
  state: "starting" | "listening";
  /** Agent 启动完成信号；接管尚未收口的上一次采集时必须等它落定，避免 stop 与 start 交叉。 */
  started: Promise<void>;
}

/** Main-process owner for the single active microphone capture run. */
export class InterviewCaptureService {
  private active?: ActiveCapture;

  constructor(private readonly agent: AgentService) {}

  async start(conversationId: string, role?: InterviewChatRole): Promise<{ sessionId: string }> {
    if (process.platform !== "win32") throw new Error("面试语音采集当前仅支持 Windows");
    await this.releaseUnfinished();

    const active: ActiveCapture = {
      sessionId: randomUUID(),
      conversationId,
      state: "starting",
      started: Promise.resolve(),
    };
    this.active = active;
    active.started = (async () => {
      if (role === undefined)
        await this.agent.startInterview(active.sessionId, active.conversationId);
      else await this.agent.startInterview(active.sessionId, active.conversationId, role);
    })();
    try {
      await active.started;
      return { sessionId: active.sessionId };
    } catch (error) {
      if (this.active === active) this.active = undefined;
      throw error;
    }
  }

  /**
   * 上一次采集的发起方已不再持有它（典型：面板在冷启动期间被切走）时，由新一次开麦接管：
   * 主进程只允许一段活动采集，先等旧会话启动落定再停，避免 stop 抢在 start 之前到达 Agent。
   */
  private async releaseUnfinished(): Promise<void> {
    const previous = this.active;
    if (!previous) return;
    await previous.started.catch(() => undefined);
    if (this.active !== previous) return;
    this.active = undefined;
    await this.agent.stopInterview(previous.sessionId).catch((error: unknown) => {
      console.warn("[interview] failed to release stale capture", error);
    });
  }

  async captureReady(sessionId: string): Promise<boolean> {
    const active = this.getActive(sessionId);
    if (active?.state !== "starting") return false;
    await this.agent.markInterviewCaptureReady(sessionId);
    if (this.active !== active) return false;
    active.state = "listening";
    return true;
  }

  async fail(sessionId: string): Promise<boolean> {
    const active = this.getActive(sessionId);
    if (!active) return false;
    this.active = undefined;
    await this.agent.failInterviewCapture(sessionId);
    return true;
  }

  async stop(sessionId: string): Promise<boolean> {
    const active = this.getActive(sessionId);
    if (!active) return false;
    this.active = undefined;
    await this.agent.stopInterview(sessionId);
    return true;
  }

  async stopActive(): Promise<void> {
    const active = this.active;
    if (!active) return;
    this.active = undefined;
    await this.agent.stopInterview(active.sessionId);
  }

  allowsMicrophonePermission(): boolean {
    return this.active?.state === "starting";
  }

  /** Receives a DTO already validated by the IPC boundary; session ownership is checked here. */
  acceptFrame(frame: InterviewPcmFrame): boolean {
    const active = this.getActive(frame.sessionId);
    if (active?.state !== "listening" || frame.source !== "candidate") return false;
    this.agent.sendInterviewPcmFrame(frame);
    return true;
  }

  acceptAudioCredit(sessionId: string, count: number): boolean {
    const active = this.getActive(sessionId);
    return (
      active?.state === "listening" &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      count <= INTERVIEW_AUDIO_CREDIT_WINDOW
    );
  }

  /** 只接收当前活动采集的监听期证据；停采后的迟到信号不进入门控。 */
  acceptInputSignal(signal: InterviewInputSignal): boolean {
    const active = this.getActive(signal.sessionId);
    if (active?.state !== "listening") return false;
    this.agent.reportInterviewInputSignal(signal);
    return true;
  }

  private getActive(sessionId: string): ActiveCapture | undefined {
    return this.active?.sessionId === sessionId ? this.active : undefined;
  }
}
