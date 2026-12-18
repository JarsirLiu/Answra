import type { ConversationSendResponse, DesktopBridge, ReplyBarActivity } from "@answra/shared";
import { isAgentServiceDisconnectedError } from "@answra/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatAttachment, ChatPendingPrompt } from "../components/panels/ChatPanel";
import { publishActivity } from "../session/activityFacts";
import { ACTOR_IDS, declareActor, withdrawActor } from "../session/actorCatalog";
import { attachmentToImage } from "./attachments";
import { activityFromConversation } from "./chatActivity";
import { useConversationSpeech } from "./useConversationSpeech";
import { useConversationView } from "./useConversationView";

interface PendingPromptEntry extends ChatPendingPrompt {
  conversationId: string;
  /** transcript 中对应 user 消息的 id；落账后据此收口本地投影。 */
  matchIds: readonly string[];
  delivery: "queued" | "steered";
  /** queued 项单独取消时使用的 host queueId；steered 随活动 Turn 一起取消。 */
  queuedId?: string;
}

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
    abortPendingWaits: abortViewPendingWaits,
    getView,
    clear,
  } = useConversationView(platform, conversationId, {
    trackActivities: operation === "answer.send",
  });
  const [pendingSubmits, setPendingSubmits] = useState(0);
  const pendingSubmitsRef = useRef(0);
  const sendPending = pendingSubmits > 0;
  // 宿主明确回到 `queued` 时才为 true：这是「排队中」的唯一事实来源。
  const [queued, setQueued] = useState(false);
  const [pendingEntries, setPendingEntries] = useState<readonly PendingPromptEntry[]>([]);
  const pendingEntriesRef = useRef<readonly PendingPromptEntry[]>([]);
  const pendingSequenceRef = useRef(0);
  const cancelVersionRef = useRef(0);
  const [sendError, setSendError] = useState<string>();
  const [hideActivities, setHideActivities] = useState(false);
  const lastActivityMessageIdRef = useRef<string | undefined>(undefined);
  // 取消必须作用于本轮真正发送到的会话：Answer 每轮创建新的 screenshot 会话，
  // hook 入参仍是固定答题会话，不能拿它当取消目标。
  const activeConversationIdRef = useRef(conversationId);
  const [thinkingMs, setThinkingMs] = useState<number>();
  const runStartRef = useRef<number | undefined>(undefined);
  const thinkingSetRef = useRef(true);
  const isChatQueue = operation === "chat.send";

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

  // 本地待投递投影：transcript 出现同一 user 消息后立即收口，不把投影写进 view.messages。
  useEffect(() => {
    const entries = pendingEntriesRef.current;
    if (entries.length === 0) return;
    const delivered = new Set(view.messages.map((message) => message.id));
    const next = entries.filter((entry) => {
      if (entry.matchIds.some((id) => delivered.has(id))) return false;
      // 旧版 host 的 steered 不带 messageId：Turn 空闲后清掉，避免永久悬挂。
      if (
        entry.delivery === "steered" &&
        entry.matchIds.length === 0 &&
        view.activeTurnId === undefined
      ) {
        return false;
      }
      return true;
    });
    if (next.length === entries.length) return;
    pendingEntriesRef.current = next;
    setPendingEntries(next);
  }, [view.messages, view.activeTurnId]);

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

  const releaseSubmit = useCallback(() => {
    pendingSubmitsRef.current = Math.max(0, pendingSubmitsRef.current - 1);
    setPendingSubmits(pendingSubmitsRef.current);
  }, []);

  const send = useCallback(
    async (
      text: string,
      attachments: ChatAttachment[],
      targetConversationId = conversationId,
      onAccepted?: () => void,
    ) => {
      if (!platform?.sendConversationMessage) throw new Error("本地 Agent 进程未运行，请重试");
      // 普通聊天同一对话只允许一条未确认提交；UI 会隐藏发送入口，这里兜底快速连按。
      if (isChatQueue && pendingSubmitsRef.current > 0) return "busy";
      const generation = cancelVersionRef.current;
      const wasIdle = !getView().activeTurnId && !getView().activeMessageId;
      setSendError(undefined);
      pendingSubmitsRef.current += 1;
      setPendingSubmits(pendingSubmitsRef.current);
      if (!isChatQueue || wasIdle) {
        thinkingSetRef.current = false;
        setThinkingMs(undefined);
        runStartRef.current = Date.now();
        const previousAssistant = [...getView().messages]
          .reverse()
          .find((message) => message.role === "assistant");
        lastActivityMessageIdRef.current = previousAssistant?.id;
        setHideActivities(Boolean(previousAssistant));
      }
      activeConversationIdRef.current = targetConversationId;
      let submitHeld = true;
      const finishSubmit = () => {
        if (!submitHeld) return;
        submitHeld = false;
        releaseSubmit();
      };
      const isCancelled = () => generation !== cancelVersionRef.current;
      const cancelAccepted = (accepted: ConversationSendResponse) => {
        finishSubmit();
        discardAccepted(accepted, targetConversationId, cancelActivity);
        return "cancelled" as const;
      };
      try {
        const images = await Promise.all(attachments.map(attachmentToImage));
        if (targetConversationId !== conversationId) {
          selectConversation(targetConversationId);
          await platform.createConversation?.(targetConversationId);
        }
        const accepted: ConversationSendResponse = await platform.sendConversationMessage({
          operation,
          conversationId: targetConversationId,
          request: { text, images },
        });
        if (isCancelled()) return cancelAccepted(accepted);
        if (isChatQueue) {
          if (!("status" in accepted) || accepted.status === "started") {
            await reconcileSnapshot(accepted.snapshot);
            if (isCancelled()) return cancelAccepted(accepted);
            finishSubmit();
            onAccepted?.();
            return accepted.turnId;
          }
          const matchIds =
            accepted.status === "steered"
              ? accepted.messageId === undefined
                ? []
                : [accepted.messageId]
              : [accepted.queueId];
          const entry: PendingPromptEntry = {
            id: `pending-${++pendingSequenceRef.current}`,
            conversationId: targetConversationId,
            text,
            images: images.map((image) => ({ ...image })),
            matchIds,
            delivery: accepted.status === "steered" ? "steered" : "queued",
            ...(accepted.status === "queued" ? { queuedId: accepted.queueId } : {}),
          };
          const next = [...pendingEntriesRef.current, entry];
          pendingEntriesRef.current = next;
          setPendingEntries(next);
          finishSubmit();
          onAccepted?.();
          return accepted.status === "steered" ? accepted.turnId : accepted.queueId;
        }
        if (!("status" in accepted) || accepted.status === "started") {
          await reconcileSnapshot(accepted.snapshot);
          if (isCancelled()) {
            finishSubmit();
            cancelActivity(targetConversationId, accepted.turnId);
            return "cancelled";
          }
          finishSubmit();
          onAccepted?.();
          const turnId = accepted.turnId;
          const outcome = await waitForOutcome(turnId);
          if (outcome === "aborted") return "cancelled";
          const runError = getView().error;
          if (runError) throw new Error(runError);
          if (outcome === "failed") throw new Error("模型请求失败");
          return turnId;
        }
        if (accepted.status === "steered") {
          finishSubmit();
          onAccepted?.();
          if (generation !== cancelVersionRef.current) {
            cancelActivity(targetConversationId, accepted.turnId);
          }
          const outcome = await waitForOutcome(accepted.turnId);
          if (outcome === "aborted") return "cancelled";
          if (outcome === "failed") throw new Error("模型请求失败");
          return accepted.turnId;
        }
        finishSubmit();
        onAccepted?.();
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
        const turnId = queuedResult.turnId;
        if (generation !== cancelVersionRef.current) cancelActivity(targetConversationId, turnId);
        const outcome = await waitForOutcome(turnId);
        if (outcome === "aborted") return "cancelled";
        const runError = getView().error;
        if (runError) throw new Error(runError);
        if (outcome === "failed") throw new Error("模型请求失败");
        return turnId;
      } catch (error) {
        finishSubmit();
        // 取消代际已生效：迟到的失败属于被放弃的提交，不再变成用户可见错误。
        if (isCancelled()) return "cancelled";
        // 链路断开由连接域统一提示；不要再把同一次失败渲染成模型错误。
        if (!isAgentServiceDisconnectedError(error)) {
          setSendError(error instanceof Error ? error.message : "发送失败");
        }
        throw error;
      }
    },
    [
      platform,
      operation,
      conversationId,
      isChatQueue,
      getView,
      cancelActivity,
      releaseSubmit,
      selectConversation,
      reconcileSnapshot,
      waitForOutcome,
    ],
  );

  const cancel = useCallback(() => {
    cancelVersionRef.current += 1;
    const targetConversationId = activeConversationIdRef.current;
    if (isChatQueue) {
      const entries = pendingEntriesRef.current;
      const cancelled = entries.filter((entry) => entry.conversationId === targetConversationId);
      if (cancelled.length > 0) {
        const remaining = entries.filter((entry) => entry.conversationId !== targetConversationId);
        pendingEntriesRef.current = remaining;
        setPendingEntries(remaining);
        for (const entry of cancelled) {
          if (entry.queuedId !== undefined && entry.queuedId !== view.activeTurnId) {
            cancelActivity(targetConversationId, entry.queuedId);
          }
        }
      }
    }
    if (view.activeTurnId) platform?.cancelTurn?.(targetConversationId, view.activeTurnId);
  }, [platform, view.activeTurnId, isChatQueue, cancelActivity]);

  const abortPendingWaits = useCallback(() => {
    abortViewPendingWaits();
    if (pendingEntriesRef.current.length > 0) {
      pendingEntriesRef.current = [];
      setPendingEntries([]);
    }
  }, [abortViewPendingWaits]);

  const clearMessages = useCallback(() => {
    clear();
    setSendError(undefined);
    setThinkingMs(undefined);
    setHideActivities(false);
    lastActivityMessageIdRef.current = undefined;
    if (pendingEntriesRef.current.length > 0) {
      pendingEntriesRef.current = [];
      setPendingEntries([]);
    }
  }, [clear]);

  const pendingPrompts = useMemo<readonly ChatPendingPrompt[]>(() => {
    const delivered = new Set(view.messages.map((message) => message.id));
    return pendingEntries
      .filter(
        (entry) =>
          entry.conversationId === conversationId &&
          !entry.matchIds.some((id) => delivered.has(id)),
      )
      .map(({ id, text, images }) => ({ id, text, images }));
  }, [pendingEntries, view.messages, conversationId]);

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
    pendingPrompts,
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

function discardAccepted(
  accepted: ConversationSendResponse,
  targetConversationId: string,
  cancelActivity: (conversationId: string, turnId: string) => void,
): void {
  if (!("status" in accepted)) {
    cancelActivity(targetConversationId, accepted.turnId);
    return;
  }
  if (accepted.status === "queued") {
    cancelActivity(targetConversationId, accepted.queueId);
    return;
  }
  cancelActivity(targetConversationId, accepted.turnId);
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
