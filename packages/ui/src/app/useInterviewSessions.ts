import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  type ConversationSessionSummary,
  type DesktopBridge,
  type InterviewChatRole,
} from "@answra/shared";
import { useCallback, useState } from "react";

const REHEARSAL_STORAGE_KEY = "answra.interview.rehearsalConversationId";
const ASSIST_STORAGE_KEY = "answra.interview.assistConversationId";
const HISTORY_PAGE_SIZE = 20;

interface InterviewHistoryState {
  sessions: readonly ConversationSessionSummary[];
  nextCursor?: string;
  loadingMore: boolean;
  error?: string;
}

const EMPTY_HISTORY: InterviewHistoryState = { sessions: [], loadingMore: false };

/**
 * 面试演练/辅助的「当前会话」与历史列表唯一 owner：只持有活动 ID 和角色分页。
 * 消息、seq 与恢复仍由 Agent 的 store/session 拥有；制作分身保持固定会话，不在此列。
 */
export function useInterviewSessions(platform: DesktopBridge | undefined) {
  const [rehearsalId, setRehearsalId] = useState(() =>
    readStoredId(REHEARSAL_STORAGE_KEY, ActiveInterviewConversationId),
  );
  const [assistId, setAssistId] = useState(() =>
    readStoredId(ASSIST_STORAGE_KEY, ActiveInterviewAssistConversationId),
  );
  const [histories, setHistories] = useState<Record<InterviewChatRole, InterviewHistoryState>>({
    rehearsal: EMPTY_HISTORY,
    assist: EMPTY_HISTORY,
  });

  const patchHistory = useCallback(
    (role: InterviewChatRole, patch: Partial<InterviewHistoryState>) => {
      setHistories((previous) => ({ ...previous, [role]: { ...previous[role], ...patch } }));
    },
    [],
  );

  const select = useCallback((role: InterviewChatRole, conversationId: string) => {
    const key = role === "rehearsal" ? REHEARSAL_STORAGE_KEY : ASSIST_STORAGE_KEY;
    const set = role === "rehearsal" ? setRehearsalId : setAssistId;
    set(conversationId);
    try {
      globalThis.localStorage?.setItem(key, conversationId);
    } catch {
      // 本地存储不可用时只影响重启后的会话选择，不阻断当前操作。
    }
  }, []);

  const refreshHistory = useCallback(
    async (role: InterviewChatRole): Promise<void> => {
      if (!platform?.listInterviewSessions) return;
      try {
        const page = await platform.listInterviewSessions(role, { limit: HISTORY_PAGE_SIZE });
        patchHistory(role, {
          sessions: page.items,
          nextCursor: page.nextCursor,
          error: undefined,
        });
      } catch (error) {
        patchHistory(role, { error: messageOf(error, "读取面试会话历史失败") });
      }
    },
    [patchHistory, platform],
  );

  const loadMoreHistory = useCallback(
    async (role: InterviewChatRole): Promise<void> => {
      const current = histories[role];
      if (
        current.nextCursor === undefined ||
        current.loadingMore ||
        !platform?.listInterviewSessions
      )
        return;
      patchHistory(role, { loadingMore: true });
      try {
        const page = await platform.listInterviewSessions(role, {
          cursor: current.nextCursor,
          limit: HISTORY_PAGE_SIZE,
        });
        setHistories((previous) => {
          const merged = new Map(
            [...previous[role].sessions, ...page.items].map((item) => [item.conversationId, item]),
          );
          return {
            ...previous,
            [role]: {
              ...previous[role],
              sessions: [...merged.values()],
              nextCursor: page.nextCursor,
              loadingMore: false,
              error: undefined,
            },
          };
        });
      } catch (error) {
        patchHistory(role, {
          loadingMore: false,
          error: messageOf(error, "读取更多面试会话失败"),
        });
      }
    },
    [histories, patchHistory, platform],
  );

  const newConversation = useCallback(
    async (role: InterviewChatRole): Promise<string> => {
      if (!platform?.newInterviewConversation) throw new Error("当前宿主不支持新建面试会话");
      const conversationId = createInterviewConversationId(role);
      await platform.newInterviewConversation(conversationId, role);
      select(role, conversationId);
      await refreshHistory(role);
      return conversationId;
    },
    [platform, refreshHistory, select],
  );

  /**
   * 显式开始演练：只由「开始面试演练」调用；进入面板或新建会话都不触发模型。
   * 已有历史时只确保会话存在，空会话才由 Agent 决定是否开场。
   */
  const beginRehearsal = useCallback(async (): Promise<void> => {
    if (!platform?.beginInterviewRehearsal) throw new Error("当前宿主不支持开始面试演练");
    await platform.beginInterviewRehearsal(rehearsalId);
  }, [platform, rehearsalId]);

  const clearConversation = useCallback(
    async (role: InterviewChatRole, conversationId: string): Promise<void> => {
      if (!platform?.clearInterviewConversation) throw new Error("当前宿主不支持清空面试会话");
      await platform.clearInterviewConversation(conversationId, role);
      await refreshHistory(role);
    },
    [platform, refreshHistory],
  );

  const resumeConversation = useCallback(
    (role: InterviewChatRole, conversationId: string): void => {
      select(role, conversationId);
    },
    [select],
  );

  const deleteConversation = useCallback(
    async (role: InterviewChatRole, conversationId: string): Promise<void> => {
      if (!platform?.deleteInterviewSession) throw new Error("当前宿主不支持删除面试会话");
      try {
        await platform.deleteInterviewSession(conversationId, role);
        // 删掉的是当前会话时立刻换一条新的，避免界面停在已删除的 ID 上。
        if ((role === "rehearsal" ? rehearsalId : assistId) === conversationId)
          await newConversation(role);
        else await refreshHistory(role);
      } catch (error) {
        patchHistory(role, { error: messageOf(error, "删除面试会话失败") });
      }
    },
    [assistId, newConversation, patchHistory, platform, refreshHistory, rehearsalId],
  );

  return {
    activeId: (role: InterviewChatRole) => (role === "rehearsal" ? rehearsalId : assistId),
    beginRehearsal,
    clearConversation,
    deleteConversation,
    history: (role: InterviewChatRole) => histories[role],
    loadMoreHistory,
    newConversation,
    refreshHistory,
    resumeConversation,
  };
}

function readStoredId(key: string, fallback: string): string {
  try {
    const stored = globalThis.localStorage?.getItem(key);
    if (stored) return stored;
  } catch {
    // 读取失败时使用固定会话。
  }
  return fallback;
}

function createInterviewConversationId(role: InterviewChatRole): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `iv-${role}-${uuid ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
