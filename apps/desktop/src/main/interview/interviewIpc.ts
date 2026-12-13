import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  INTERVIEW_HANDOFF_MAX_CHARS,
  InterviewChannels,
  type InterviewInputSignal,
  type InterviewPcmFrame,
  type InterviewStageRequest,
  isInterviewChatRole,
  isInterviewConversationId,
} from "@answra/shared";
import { type BrowserWindow, type IpcMainEvent, ipcMain, session } from "electron";
import type { AgentService } from "../agent/agentService";
import { parseConversationImages } from "../agent/conversationImages";
import { getWindow, isWindowFromSender } from "../window";
import { InterviewCaptureService } from "./interviewCaptureService";

/** IPC and permission boundary for the current microphone-only interview input. */
export function registerInterviewIpc(agent: AgentService) {
  const capture = new InterviewCaptureService(agent);

  ipcMain.handle(InterviewChannels.Start, async (event, payload: unknown) => {
    const window = getWindow();
    if (!isWindowFromSender(window, event)) throw new Error("非法调用方");
    const body = typeof payload === "object" && payload !== null ? payload : undefined;
    const conversationId = body ? (body as { conversationId?: unknown }).conversationId : undefined;
    const role = body ? (body as { role?: unknown }).role : undefined;
    if (
      !isInterviewConversationId(conversationId) ||
      (role !== undefined && !isInterviewChatRole(role)) ||
      !agent.isInterviewConversation(conversationId, role)
    )
      throw new Error("面试会话无效");

    return capture.start(conversationId, role);
  });

  ipcMain.handle(InterviewChannels.Message, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { conversationId?: unknown; text?: unknown } | null;
    const conversationId = body?.conversationId ?? ActiveInterviewConversationId;
    if (
      !isInterviewConversationId(conversationId) ||
      !agent.isInterviewConversation(conversationId, "rehearsal") ||
      typeof body?.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 32_000
    )
      throw new Error("演练消息无效");
    return agent.sendInterviewMessage(conversationId, body.text);
  });

  ipcMain.handle(InterviewChannels.Snapshot, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const conversationId = readOptionalConversationId(payload) ?? ActiveInterviewConversationId;
    if (!agent.isInterviewConversation(conversationId, "rehearsal"))
      throw new Error("面试会话无效");
    return agent.getInterviewRehearsalSnapshot(conversationId);
  });

  ipcMain.handle(InterviewChannels.RehearsalOpen, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const conversationId = readOptionalConversationId(payload) ?? ActiveInterviewConversationId;
    return agent.openInterviewRehearsal(conversationId);
  });

  ipcMain.handle(InterviewChannels.RehearsalBegin, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const conversationId = readOptionalConversationId(payload) ?? ActiveInterviewConversationId;
    const handoff = readOptionalHandoff(payload);
    return handoff === undefined
      ? agent.beginInterviewRehearsal(conversationId)
      : agent.beginInterviewRehearsal(conversationId, handoff);
  });

  ipcMain.handle(InterviewChannels.AssistOpen, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const conversationId =
      readOptionalConversationId(payload) ?? ActiveInterviewAssistConversationId;
    return agent.openInterviewAssist(conversationId);
  });

  ipcMain.handle(InterviewChannels.AssistMessage, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { text?: unknown; conversationId?: unknown } | null;
    const conversationId = body?.conversationId ?? ActiveInterviewAssistConversationId;
    if (
      !isInterviewConversationId(conversationId) ||
      !agent.isInterviewConversation(conversationId, "assist") ||
      typeof body?.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 32_000
    )
      throw new Error("面试辅助消息无效");
    return agent.sendInterviewAssistMessage(body.text, conversationId);
  });

  ipcMain.handle(InterviewChannels.AssistSnapshot, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const conversationId =
      readOptionalConversationId(payload) ?? ActiveInterviewAssistConversationId;
    if (!agent.isInterviewConversation(conversationId, "assist")) throw new Error("面试会话无效");
    return agent.getInterviewAssistSnapshot(conversationId);
  });

  ipcMain.handle(InterviewChannels.NewConversation, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { conversationId?: unknown; role?: unknown } | null;
    const conversationId = body?.conversationId;
    const role = body?.role;
    if (!isInterviewConversationId(conversationId) || !isInterviewChatRole(role))
      throw new Error("新建面试会话无效");
    return agent.newInterviewConversation(conversationId, role);
  });

  ipcMain.handle(InterviewChannels.ClearConversation, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { conversationId?: unknown; role?: unknown } | null;
    const conversationId = body?.conversationId;
    const role = body?.role;
    if (
      !isInterviewConversationId(conversationId) ||
      !isInterviewChatRole(role) ||
      !agent.isInterviewConversation(conversationId, role)
    )
      throw new Error("清空面试会话无效");
    return agent.clearInterviewConversation(conversationId, role);
  });

  ipcMain.handle(InterviewChannels.ListSessions, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { role?: unknown; cursor?: unknown; limit?: unknown } | null;
    const role = body?.role;
    if (!isInterviewChatRole(role)) throw new Error("面试会话历史无效");
    if (body?.cursor !== undefined && typeof body.cursor !== "string")
      throw new Error("面试会话历史无效");
    if (
      body?.limit !== undefined &&
      (!Number.isInteger(body.limit) || (body.limit as number) < 1 || (body.limit as number) > 200)
    )
      throw new Error("面试会话历史无效");
    return agent.listInterviewSessions(role, {
      ...(body?.cursor === undefined ? {} : { cursor: body.cursor as string }),
      ...(body?.limit === undefined ? {} : { limit: body.limit as number }),
    });
  });

  ipcMain.handle(InterviewChannels.DeleteSession, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { conversationId?: unknown; role?: unknown } | null;
    const conversationId = body?.conversationId;
    const role = body?.role;
    if (!isInterviewConversationId(conversationId) || !isInterviewChatRole(role))
      throw new Error("删除面试会话无效");
    await agent.deleteInterviewSession(conversationId, role);
  });

  ipcMain.handle(InterviewChannels.IntakeOpen, async (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    return agent.openInterviewIntake();
  });

  ipcMain.handle(InterviewChannels.IntakeMessage, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    const body = payload as { text?: unknown; images?: unknown } | null;
    const text = body?.text;
    if (typeof text !== "string" || text.length > 32_000) throw new Error("面试消息无效");
    const images = parseConversationImages(body?.images);
    if (!text.trim() && images.length === 0) throw new Error("面试消息无效");
    return agent.sendInterviewIntakeMessage(text, images);
  });

  ipcMain.handle(InterviewChannels.IntakeSnapshot, async (event) => {
    if (!isWindowFromSender(getWindow(), event)) throw new Error("非法调用");
    return agent.getInterviewIntakeSnapshot();
  });

  ipcMain.handle(InterviewChannels.CaptureReady, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isSessionPayload(payload))
      throw new Error("非法调用方");
    if (!(await capture.captureReady(payload.sessionId))) throw new Error("面试采集会话已失效");
  });

  ipcMain.handle(InterviewChannels.CaptureFailed, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isSessionPayload(payload))
      throw new Error("非法调用方");
    await capture.fail(payload.sessionId);
  });

  ipcMain.handle(InterviewChannels.Stop, async (event, payload: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isSessionPayload(payload))
      throw new Error("非法调用方");
    await capture.stop(payload.sessionId);
  });

  const onAudioFrame = (event: IpcMainEvent, frame: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isPcmFrame(frame)) return;
    capture.acceptFrame(frame);
  };
  ipcMain.on(InterviewChannels.AudioFrame, onAudioFrame);
  const onInputSignal = (event: IpcMainEvent, signal: unknown) => {
    if (!isWindowFromSender(getWindow(), event) || !isInputSignal(signal)) return;
    capture.acceptInputSignal(signal);
  };
  ipcMain.on(InterviewChannels.InputSignal, onInputSignal);
  const unsubscribeAudioCredits = agent.onInterviewAudioCredit((credit) => {
    if (!capture.acceptAudioCredit(credit.sessionId, credit.count)) return;
    getWindow()?.webContents.send(InterviewChannels.AudioCredit, credit);
  });
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const window = getWindow();
      const trustedMainFrame = details.isMainFrame && window?.webContents === webContents;
      const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
      const isAuthorizedMicrophoneRequest =
        permission === "media" &&
        trustedMainFrame &&
        mediaTypes?.length === 1 &&
        mediaTypes[0] === "audio" &&
        capture.allowsMicrophonePermission();
      const authorized = isAuthorizedMicrophoneRequest;
      if (!authorized && (permission === "media" || permission === "display-capture")) {
        console.warn("[interview] media permission denied", {
          permission,
          trustedMainFrame,
          mediaTypes,
          captureStarting: capture.allowsMicrophonePermission(),
        });
      }
      callback(authorized);
    },
  );
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, _requestingOrigin, details) => {
      const window = getWindow();
      return (
        permission === "media" &&
        webContents === window?.webContents &&
        details.isMainFrame &&
        details.mediaType === "audio" &&
        capture.allowsMicrophonePermission()
      );
    },
  );

  return {
    async stopActive(): Promise<void> {
      await capture.stopActive();
    },
    /** Agent 判定的阶段请求只转发给 renderer；renderer 走与按钮相同的显式开始路径。 */
    requestStage(request: InterviewStageRequest): void {
      getWindow()?.webContents.send(InterviewChannels.StageRequest, request);
    },
    bindWindow(window: BrowserWindow): void {
      window.once("closed", () => {
        void capture.stopActive().catch((error: unknown) => {
          console.warn("[interview] failed to stop capture after window close", error);
        });
      });
    },
    dispose(): void {
      session.defaultSession.setDisplayMediaRequestHandler(null);
      session.defaultSession.setPermissionRequestHandler(null);
      session.defaultSession.setPermissionCheckHandler(null);
      ipcMain.removeHandler(InterviewChannels.Start);
      ipcMain.removeHandler(InterviewChannels.Message);
      ipcMain.removeHandler(InterviewChannels.Snapshot);
      ipcMain.removeHandler(InterviewChannels.RehearsalOpen);
      ipcMain.removeHandler(InterviewChannels.RehearsalBegin);
      ipcMain.removeHandler(InterviewChannels.AssistOpen);
      ipcMain.removeHandler(InterviewChannels.AssistMessage);
      ipcMain.removeHandler(InterviewChannels.AssistSnapshot);
      ipcMain.removeHandler(InterviewChannels.IntakeOpen);
      ipcMain.removeHandler(InterviewChannels.IntakeMessage);
      ipcMain.removeHandler(InterviewChannels.IntakeSnapshot);
      ipcMain.removeHandler(InterviewChannels.NewConversation);
      ipcMain.removeHandler(InterviewChannels.ClearConversation);
      ipcMain.removeHandler(InterviewChannels.ListSessions);
      ipcMain.removeHandler(InterviewChannels.DeleteSession);
      ipcMain.removeHandler(InterviewChannels.CaptureReady);
      ipcMain.removeHandler(InterviewChannels.CaptureFailed);
      ipcMain.removeHandler(InterviewChannels.Stop);
      ipcMain.removeListener(InterviewChannels.AudioFrame, onAudioFrame);
      ipcMain.removeListener(InterviewChannels.InputSignal, onInputSignal);
      unsubscribeAudioCredits();
    },
  };
}

function readOptionalConversationId(payload: unknown): string | undefined {
  if (payload === undefined) return undefined;
  if (typeof payload !== "object" || payload === null) throw new Error("面试会话无效");
  const conversationId = (payload as { conversationId?: unknown }).conversationId;
  if (conversationId === undefined) return undefined;
  if (!isInterviewConversationId(conversationId)) throw new Error("面试会话无效");
  return conversationId;
}

/** 交接说明只进入开场模型请求；空白视为没有交接，超长由宿主拒绝。 */
function readOptionalHandoff(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const handoff = (payload as { handoff?: unknown }).handoff;
  if (handoff === undefined) return undefined;
  if (typeof handoff !== "string" || handoff.length > INTERVIEW_HANDOFF_MAX_CHARS)
    throw new Error("演练交接说明无效");
  const trimmed = handoff.trim();
  return trimmed ? trimmed : undefined;
}

function isSessionPayload(value: unknown): value is { sessionId: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { sessionId?: unknown }).sessionId === "string" &&
    (value as { sessionId: string }).sessionId.length > 0 &&
    (value as { sessionId: string }).sessionId.length <= 128
  );
}

function isPcmFrame(value: unknown): value is InterviewPcmFrame {
  if (typeof value !== "object" || value === null) return false;
  const frame = value as Partial<InterviewPcmFrame>;
  return (
    typeof frame.sessionId === "string" &&
    frame.sessionId.length > 0 &&
    frame.sessionId.length <= 128 &&
    frame.source === "candidate" &&
    Number.isSafeInteger(frame.sequence) &&
    (frame.sequence ?? -1) >= 0 &&
    Number.isSafeInteger(frame.startSample) &&
    (frame.startSample ?? -1) >= 0 &&
    frame.sampleRate === 16_000 &&
    frame.channels === 1 &&
    frame.encoding === "pcm_s16le" &&
    frame.pcm instanceof Uint8Array &&
    frame.pcm.byteLength > 0 &&
    frame.pcm.byteLength <= 3_200 &&
    frame.pcm.byteLength % 2 === 0
  );
}

function isInputSignal(value: unknown): value is InterviewInputSignal {
  if (typeof value !== "object" || value === null) return false;
  const signal = value as Partial<InterviewInputSignal>;
  const ratio = (input: unknown): input is number =>
    typeof input === "number" && Number.isFinite(input) && input >= 0 && input <= 1;
  return (
    typeof signal.sessionId === "string" &&
    signal.sessionId.length > 0 &&
    signal.sessionId.length <= 128 &&
    ratio(signal.echoScore) &&
    ratio(signal.micEnergy) &&
    ratio(signal.noiseFloor)
  );
}
