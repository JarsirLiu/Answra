/** `/sessions` 会话浏览器：live 会话在前、历史摘要其后；支持切换、停止与二次确认删除。 */
import type { ConversationSessionSummary } from "@answra/shared";
import { Box, Text, useInput, useWindowSize } from "ink";
import { useEffect, useState } from "react";
import type { TuiSessionPresence } from "../app/sessionPresence";
import { PanelFrame } from "../chrome/PanelFrame";
import { POINTER, TUI_THEME } from "../chrome/theme";
import { truncateToWidth } from "../commands/paletteLayout";
import type { SessionsPanelData } from "./panel";
import {
  SESSION_STAMP_LENGTH,
  type SessionListRow,
  sessionActivityColumns,
  sessionListRows,
  sessionRowMark,
  sessionRowStamp,
} from "./sessions/sessionRows";

const VISIBLE_SESSIONS = 12;
const PAGE_STEP = VISIBLE_SESSIONS - 1;
/** 运行中会话的耗时刷新间隔；只在有计时行时启动。 */
const ELAPSED_TICK_MS = 1000;
/** `PanelFrame` 内容区左右各 padding 2 列；标题列必须扣除，否则长标题会挤压固定列。 */
const PANEL_CONTENT_PADDING_COLUMNS = 4;
/** 固定展示列：焦点标记 + 空格 + 状态标记 + 空格。 */
const LABEL_PREFIX_COLUMNS = 4;
const ID_LENGTH = 8;
const SESSION_ID_COLUMNS = ID_LENGTH + 1;
const SESSION_STAMP_COLUMNS = SESSION_STAMP_LENGTH + 1;

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: SessionsPanelData }
  | { readonly kind: "error"; readonly message: string };

export function SessionsPanel({
  load,
  resume,
  remove,
  stop,
  live = [],
  copyText,
  close,
}: {
  load(cursor?: string): Promise<SessionsPanelData>;
  resume(conversationId: string): Promise<void>;
  remove(conversationId: string): Promise<void>;
  stop(conversationId: string): Promise<void>;
  /** 本进程已注册会话；由 store 发布，变化时列表实时刷新。 */
  live?: readonly TuiSessionPresence[];
  copyText?(text: string): void;
  close(): void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [pendingDelete, setPendingDelete] = useState<string>();

  useEffect(() => {
    let alive = true;
    load()
      .then((data) => {
        if (!alive) return;
        setState({ kind: "ready", data });
      })
      .catch((cause: unknown) => {
        if (alive) setState({ kind: "error", message: messageOf(cause) });
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const { columns } = useWindowSize();
  const history: readonly ConversationSessionSummary[] =
    state.kind === "ready" ? state.data.sessions : [];
  const rows = sessionListRows(live, history);
  const titleColumns = Math.max(
    1,
    columns -
      PANEL_CONTENT_PADDING_COLUMNS -
      LABEL_PREFIX_COLUMNS -
      SESSION_ID_COLUMNS -
      SESSION_STAMP_COLUMNS,
  );
  const activityColumns = sessionActivityColumns(titleColumns);
  // 只有存在计时行时才走秒级重绘；空闲列表不该持续触发渲染。
  const ticking = rows.some(
    (row) => row.live && row.status === "running" && row.startedAt !== undefined,
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);
  const maxStart = Math.max(0, rows.length - VISIBLE_SESSIONS);
  const windowStart = Math.min(Math.max(0, selected - VISIBLE_SESSIONS + 1), maxStart);
  const visible = rows.slice(windowStart, windowStart + VISIBLE_SESSIONS);
  const above = windowStart;
  const below = rows.length - windowStart - visible.length;
  const hasMore = state.kind === "ready" && state.data.nextCursor !== undefined;
  const loadError =
    state.kind === "error" ? state.message : state.kind === "ready" ? state.data.error : undefined;
  const shownError = error ?? loadError;

  // live 会话可能在面板打开期间被停止或删除，焦点必须跟着列表收缩。
  useEffect(() => {
    setSelected((index) => Math.min(index, Math.max(0, rows.length - 1)));
  }, [rows.length]);

  const choose = async (conversationId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await resume(conversationId);
      close();
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  const stopSelected = async (row: SessionListRow): Promise<void> => {
    if (busy) return;
    if (row.status === "idle" && row.queued === 0) {
      setNotice("该会话已空闲，无需停止。");
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    setPendingDelete(undefined);
    try {
      await stop(row.conversationId);
      setNotice(`已请求停止会话：${row.conversationId}`);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeSelected = async (row: SessionListRow): Promise<void> => {
    if (busy) return;
    if (!isDeletable(row)) {
      setPendingDelete(undefined);
      setNotice("运行中的会话不能删除，先按 x 停止。");
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    setPendingDelete(undefined);
    try {
      await remove(row.conversationId);
      if (state.kind === "ready" && row.conversationId === state.data.current) {
        close();
        return;
      }
      setState((previous) => {
        if (previous.kind !== "ready") return previous;
        return {
          kind: "ready",
          data: {
            ...previous.data,
            sessions: previous.data.sessions.filter(
              (session) => session.conversationId !== row.conversationId,
            ),
          },
        };
      });
      setNotice(`已删除会话：${row.conversationId}`);
      setBusy(false);
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  };

  const loadMore = async (): Promise<void> => {
    if (state.kind !== "ready" || state.data.nextCursor === undefined || loadingMore || busy)
      return;
    setLoadingMore(true);
    setError(undefined);
    try {
      const next = await load(state.data.nextCursor);
      setState((previous) => {
        if (previous.kind !== "ready") return previous;
        const merged = new Map(
          [...previous.data.sessions, ...next.sessions].map((item) => [item.conversationId, item]),
        );
        return {
          kind: "ready",
          data: {
            ...previous.data,
            current: next.current,
            sessions: [...merged.values()],
            nextCursor: next.nextCursor,
            error: next.error,
          },
        };
      });
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoadingMore(false);
    }
  };

  useInput(
    (input, key) => {
      if (busy || loadingMore) return;
      if (key.ctrl && input === "y") {
        const target = rows[selected];
        if (target !== undefined) {
          copyText?.(target.conversationId);
          setNotice(`已复制会话 ID：${target.conversationId}`);
        }
        return;
      }
      if (key.ctrl && input === "d") {
        const target = rows[selected];
        if (target === undefined) return;
        if (!isDeletable(target)) {
          setPendingDelete(undefined);
          setNotice("运行中的会话不能删除，先按 x 停止。");
          return;
        }
        if (pendingDelete === target.conversationId) {
          void removeSelected(target);
        } else {
          setPendingDelete(target.conversationId);
          setNotice(`再按 Ctrl+D 确认删除：${target.conversationId}`);
        }
        return;
      }
      if (!key.ctrl && !key.meta && input === "x") {
        const target = rows[selected];
        if (target !== undefined) void stopSelected(target);
        return;
      }
      if (key.escape) {
        close();
        return;
      }
      if (rows.length === 0) return;
      if (key.upArrow) {
        setPendingDelete(undefined);
        setNotice(undefined);
        setSelected((index) => (index - 1 + rows.length) % rows.length);
        return;
      }
      if (key.downArrow) {
        setPendingDelete(undefined);
        setNotice(undefined);
        if (selected === rows.length - 1 && state.kind === "ready" && state.data.nextCursor) {
          void loadMore();
          return;
        }
        setSelected((index) => (index + 1) % rows.length);
        return;
      }
      if (key.pageUp) {
        setPendingDelete(undefined);
        setNotice(undefined);
        setSelected((index) => Math.max(0, index - PAGE_STEP));
        return;
      }
      if (key.pageDown) {
        setPendingDelete(undefined);
        setNotice(undefined);
        if (selected === rows.length - 1 && state.kind === "ready" && state.data.nextCursor) {
          void loadMore();
          return;
        }
        setSelected((index) => Math.min(rows.length - 1, index + PAGE_STEP));
        return;
      }
      if (!key.return) return;
      const target = rows[selected];
      if (target !== undefined) void choose(target.conversationId);
    },
    { isActive: !busy && !loadingMore },
  );

  return (
    <PanelFrame
      title="会话"
      description="Enter 切换，x 停止，Ctrl+Y 复制完整 ID，Ctrl+D 删除，Esc 关闭。"
      footer={
        busy
          ? "正在处理会话…"
          : loadingMore
            ? "正在加载更多会话…"
            : rows.length === 0
              ? "Esc 关闭"
              : "↑/↓ 选择 · PgUp/PgDn 翻页 · Enter 切换 · x 停止 · Ctrl+Y 复制 ID · Ctrl+D 删除 · Esc 关闭"
      }
    >
      <Box flexDirection="column">
        {state.kind === "loading" ? <Text dimColor>正在读取会话…</Text> : null}
        {shownError === undefined ? null : (
          <Box marginBottom={1}>
            <Text color={TUI_THEME.error}>{shownError}</Text>
          </Box>
        )}
        {notice === undefined ? null : (
          <Box marginBottom={1}>
            <Text dimColor>{notice}</Text>
          </Box>
        )}
        {above > 0 ? <Text dimColor> ↑ {above} more…</Text> : null}
        {visible.map((row, index) => {
          const focused = windowStart + index === selected;
          const rowColor = focused ? TUI_THEME.suggestion : TUI_THEME.text;
          const mark = sessionRowMark(row);
          const markColor =
            mark.tone === "running"
              ? TUI_THEME.suggestion
              : mark.tone === "success"
                ? TUI_THEME.success
                : mark.tone === "error"
                  ? TUI_THEME.error
                  : rowColor;
          const activity = activityColumns > 0 ? row.activity : undefined;
          const textColumns =
            activity === undefined ? titleColumns : titleColumns - activityColumns;
          return (
            <Box key={row.conversationId}>
              <Text color={rowColor}>{focused ? POINTER : " "} </Text>
              <Text color={markColor} dimColor={mark.tone === "muted"}>
                {mark.glyph}{" "}
              </Text>
              <Text color={rowColor}>
                {sessionId(row)} {sessionStamp(row, now)}{" "}
              </Text>
              <Text bold={focused} color={rowColor} wrap="truncate">
                {truncateToWidth(sessionTitle(row), textColumns)}
              </Text>
              {activity === undefined ? null : (
                <Text dimColor> {truncateToWidth(activity, activityColumns - 1)}</Text>
              )}
            </Box>
          );
        })}
        {below > 0 || hasMore ? (
          <Text dimColor> ↓ {below > 0 ? `${below} more…` : "more…"}</Text>
        ) : null}
        {state.kind === "ready" && rows.length === 0 && shownError === undefined ? (
          <Text dimColor>当前 workspace 还没有会话。</Text>
        ) : null}
      </Box>
    </PanelFrame>
  );
}

function isDeletable(row: SessionListRow): boolean {
  return row.status === "idle" && row.queued === 0;
}

function sessionId(row: SessionListRow): string {
  return row.conversationId.slice(0, ID_LENGTH).padEnd(ID_LENGTH);
}

function sessionStamp(row: SessionListRow, now: number): string {
  return sessionRowStamp(row, now);
}

/** 标题只保留单行：折叠换行与连续空白，宽度截断留给调用点按终端列宽处理。 */
function sessionTitle(row: SessionListRow): string {
  return row.title.replace(/\s+/g, " ").trim();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
