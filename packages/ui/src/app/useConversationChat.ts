import type { DesktopBridge, ReplyBarActivity } from "@answra/shared";
import { isAgentServiceDisconnectedError } from "@answra/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatAttachment } from "../components/panels/ChatPanel";
import { publishActivity } from "../session/activityFacts";
import { ACTOR_IDS, declareActor, withdrawActor } from "../session/actorCatalog";
import { attachmentToImage } from "./attachments";
import { activityFromConversation } from "./chatActivity";
import { useConversationSpeech } from "./useConversationSpeech";
import { useConversationView } from "./useConversationView";

function useAiConversation(
  platform: DesktopBridge | undefined,
  conversationId: string,
  operation: "chat.send" | "answer.send" = "chat.send",
) {
  const {
    view,
    selectConversation,
    reconcileSnapshot,
    waitForOutcome,
    abortPendingWaits,
    getView,
    clear,
  } = useConversationView(platform, conversationId, {
    trackActivities: operation === "answer.send",
  });
  const [sendPending, setSendPending] = useState(false);
  // 宿主明确回到 `queued` 时才为 true：这是「排队中」的唯一事实来源。
  const [queued, setQueued] = useState(false);
  const [sendError, setSendError] = useState<string>();
  const [hideActivities, setHideActivities] = useState(false);
  const lastActivityMessageIdRef = useRef<string | undefined>(undefined);
  const cancelRequestedRef = useRef(false);
  // 取消必须作用于本轮真正发送到的会话：Answer 每轮创建新的 screenshot 会话，
  // hook 入参仍是固定答题会话，不能拿它当取消目标。
  const activeConversationIdRef = useRef(conversationId);
  const [thinkingMs, setThinkingMs] = useState<number>();
  const runStartRef = useRef<number | undefined>(undefined);
  const thinkingSetRef = useRef(true);

  // 活动事实由拥有它的 hook 自己发布：面板不再逐层往上传，桌宠只订阅。
  const actorId = operation === "answer.send" ? ACTOR_IDS.answer : ACTOR_IDS.chat;
  const actorMode = operation === "answer.send" ? "exam" : "conversation";
  const replyError = sendError ?? (hasMessageError(view) ? undefined : view.error);
  const activity = useMemo(
    () =>
      activityFromConversation({
        activeTurnId: view.activeTurnId,
        activeMessageId: view.activeMessageId,
        sendPending,
        queued,
        replyError,
        messages: view.messages,
      }),
    [view.activeMessageId, view.activeTurnId, view.messages, sendPending, queued, replyError],
  );
  useEffect(() => {
    publishActivity(actorId, activity);
  }, [actorId, activity]);
  useEffect(() => () => publishActivity(actorId, undefined), [actorId]);
  // 占用声明与活动事实分开：会话切换只改这里，不重发动态状态。
  useEffect(() => {
    declareActor({ actorId, mode: actorMode, conversationId });
    return () => withdrawActor(actorId);
  }, [actorId, actorMode, conversationId]);

  // 气泡文本：只投影本轮真正流式过的正文，收口补 final；节流在组合根。
  useConversationSpeech(actorId, view, replyError);

  useEffect(() => {
    if (!hideActivities) return;
    const lastAssistant = [...view.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    if (
      !lastActivityMessageIdRef.current ||
      lastAssistant?.id !== lastActivityMessageIdRef.current
    ) {
      setHideActivities(false);
    }
  }, [hideActivities, view.messages]);

  // 思考耗时：从本轮发起计时，到助手正文出现第一个字为止。
  useEffect(() => {
    if (thinkingSetRef.current || !view.activeMessageId) return;
    const active = view.messages.find((message) => message.id === view.activeMessageId);
    if (active?.text && runStartRef.current !== undefined) {
      thinkingSetRef.current = true;
      setThinkingMs(Date.now() - runStartRef.current);
    }
  }, [view.activeMessageId, view.messages]);

  const replyActivities = useMemo<ReplyBarActivity[]>(() => {
    if (hideActivities) return [];
    const message = view.activeMessageId
      ? view.messages.find((item) => item.id === view.activeMessageId)
      : [...view.messages].reverse().find((item) => item.role === "assistant");
    return [...(message?.activities ?? [])];
  }, [hideActivities, view.activeMessageId, view.messages]);

  const cancelActivity = useCallback(
    (targetConversationId: string, turnId: string) => {
      platform?.cancelTurn?.(targetConversationId, turnId);
    },
    [platform],
  );

  const send = useCallback(
    async (
      text: string,
      attachments: ChatAttachment[],
      targetConversationId = conversationId,
      onAccepted?: () => void,
    ) => {
      if (!platform?.sendConversationMessage) throw new Error("本地 Agent 进程未运行，请重试");
      setSendError(undefined);
      setSendPending(true);
      thinkingSetRef.current = false;
      setThinkingMs(undefined);
      runStartRef.current = Date.now();
      cancelRequestedRef.current = false;
      activeConversationIdRef.current = targetConversationId;
      const previousAssistant = [...view.messages]
        .reverse()
        .find((message) => message.role === "assistant");
      lastActivityMessageIdRef.current = previousAssistant?.id;
      setHideActivities(Boolean(previousAssistant));
      try {
        const images = await Promise.all(attachments.map(attachmentToImage));
        if (targetConversationId !== conversationId) {
          selectConversation(targetConversationId);
          await platform.createConversation?.(targetConversationId);
        }
        const accepted = await platform.sendConversationMessage({
          operation,
          conversationId: targetConversationId,
          request: { text, images },
        });
        if (!("status" in accepted) || accepted.status === "started") {
          await reconcileSnapshot(accepted.snapshot);
        }
        onAccepted?.();
        let turnId: string;
        if (
          !("status" in accepted) ||
          accepted.status === "started" ||
          accepted.status === "steered"
        ) {
          // steered 已进入当前活动 Turn，直接等待该 Turn 收口。
          turnId = accepted.turnId;
        } else {
          if (!platform.waitForConversationQueue) throw new Error("当前宿主未提供排队消息等待能力");
          setQueued(true);
          const queuedResult = await platform.waitForConversationQueue(
            targetConversationId,
            accepted.queueId,
          );
          setQueued(false);
          if (queuedResult.outcome !== "completed") {
            if (queuedResult.outcome === "aborted") return "cancelled";
            throw new Error("模型请求失败");
          }
          if (!queuedResult.turnId) throw new Error("排队消息未启动");
          turnId = queuedResult.turnId;
        }
        if (cancelRequestedRef.current) cancelActivity(targetConversationId, turnId);
        const outcome = await waitForOutcome(turnId);
        if (outcome === "aborted") return "cancelled";
        const runError = getView().error;
        if (runError) throw new Error(runError);
        if (outcome === "failed") throw new Error("模型请求失败");
        return turnId;
      } catch (error) {
        // 链路断开由连接域统一提示；不要再把同一次失败渲染成模型错误。
        if (!isAgentServiceDisconnectedError(error)) {
          setSendError(error instanceof Error ? error.message : "发送失败");
        }
        throw error;
      } finally {
        setSendPending(false);
        setQueued(false);
      }
    },
    [
      platform,
      operation,
      conversationId,
      view.messages,
      selectConversation,
      reconcileSnapshot,
      cancelActivity,
      waitForOutcome,
      getView,
    ],
  );

  const cancel = useCallback(() => {
    cancelRequestedRef.current = true;
    if (view.activeTurnId)
      platform?.cancelTurn?.(activeConversationIdRef.current, view.activeTurnId);
  }, [platform, view.activeTurnId]);

  const clearMessages = useCallback(() => {
    clear();
    setSendError(undefined);
    setThinkingMs(undefined);
    setHideActivities(false);
    lastActivityMessageIdRef.current = undefined;
  }, [clear]);

  return {
    activeTurnId: view.activeTurnId,
    activeMessageId: view.activeMessageId,
    abortPendingWaits,
    cancel,
    clearMessages,
    contextCompaction: view.contextCompaction,
    contextCompactionBoundaries: view.contextCompactionBoundaries,
    contextUsage: view.contextUsage,
    contextPruning: view.contextPruning,
    reconcileSnapshot,
    messages: view.messages,
    // 会话级 error 只在没有消息承载失败原因时兜底，避免与消息内提示重复。
    replyError,
    replyPending: Boolean(view.activeTurnId || view.activeMessageId || sendPending),
    sendPending,
    queued,
    replyActivities,
    retry: view.retry,
    send,
    thinkingMs,
  };
}

export function useGeneralChat(platform: DesktopBridge | undefined, conversationId: string) {
  return useAiConversation(platform, conversationId, "chat.send");
}

/** 失败原因已经归位到某条消息时，会话级尾注只保留本地发送错误。 */
function hasMessageError(view: { messages: ReadonlyArray<{ errorText?: string }> }): boolean {
  return view.messages.some((message) => message.errorText !== undefined);
}

export function useScreenshotAnswer(platform: DesktopBridge | undefined, conversationId: string) {
  return useAiConversation(platform, conversationId, "answer.send");
}
