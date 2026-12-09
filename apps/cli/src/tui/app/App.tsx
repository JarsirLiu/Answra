/** TUI 根布局：滚动 transcript + 活动行 + Claude 式输入框/状态行。 */

import { contextCompactionLabel } from "@answra/ui/conversation-view";
import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ImageAttachment } from "../../image/attachment";
import type { ImageAttachmentReader } from "../../image/ports";
import { BackgroundSessions } from "../chrome/BackgroundSessions";
import { Spinner } from "../chrome/Spinner";
import { StatusLine } from "../chrome/StatusLine";
import { TUI_THEME } from "../chrome/theme";
import { PromptInput } from "../composer/PromptInput";
import type { PointerSource } from "../interaction/pointerInput";
import type { TuiSelectionStore } from "../interaction/selectionStore";
import type { TuiSetupStep } from "../modelSetup";
import { NotificationLine } from "../notices/NotificationLine";
import { EffortPicker } from "../panels/EffortPicker";
import { HelpPanel } from "../panels/HelpPanel";
import { McpPanel } from "../panels/McpPanel";
import { ModelPicker } from "../panels/ModelPicker";
import type { TuiPanelHandlers } from "../panels/panel";
import { ProviderPicker } from "../panels/provider/ProviderPicker";
import { SessionsPanel } from "../panels/SessionsPanel";
import { SkillsPanel } from "../panels/SkillsPanel";
import { StatusPanel } from "../panels/StatusPanel";
import { ContextPruningNotice } from "../transcript/ContextPruningNotice";
import { COMPACTION_FAILURE_TEXT, COMPACTION_SPINNER_MESSAGE } from "../transcript/compactionText";
import { MarkdownColumnsContext } from "../transcript/markdown/columns";
import { QueuedPrompts } from "../transcript/QueuedPrompts";
import { SelectionContext } from "../transcript/SelectableText";
import { VirtualTranscript } from "../transcript/VirtualTranscript";
import type { TuiViewStore } from "./viewStore";

const NO_SUBSCRIBE = () => () => {};
const ZERO_VERSION = () => 0;
// Ink full-clears every fullscreen frame on Windows. Leave one row unused so the frame
// stays in incremental rendering and streaming text does not repaint the whole viewport.
const WINDOWS_RESERVED_FRAME_ROWS = 1;
const SETUP_HINTS: Record<TuiSetupStep, string> = {
  "base-url": "输入 Base URL，例如 http://127.0.0.1:11434/v1 · Enter 继续",
  "api-key": "输入 API Key，本地端点可留空 · Enter 继续",
  "model-id": "输入模型 ID，例如 qwen2.5-coder:7b · Enter 完成",
};

export function App({
  store,
  botName,
  workspaceRoot,
  onSubmit,
  onCancel,
  onExitReady,
  pointerSource,
  selectionStore,
  onCopySelection,
  onCopyText,
  onSelectAll,
  onClearSelection,
  imageReader,
  onPasteError,
  onOpenSessions,
  panelHandlers,
}: {
  store: TuiViewStore;
  botName: string;
  workspaceRoot: string;
  onSubmit: (text: string, images?: readonly ImageAttachment[]) => void;
  onCancel: () => void;
  imageReader?: ImageAttachmentReader;
  onPasteError?: (message: string) => void;
  onExitReady?: (exit: () => void) => void;
  pointerSource?: PointerSource;
  selectionStore?: TuiSelectionStore;
  onCopySelection?: () => void;
  onCopyText?: (text: string) => void;
  onSelectAll?: () => void;
  onClearSelection?: () => void;
  /** Shift+↓ 入口；能力检查与 /sessions 一致，由宿主注入。 */
  onOpenSessions?: () => void;
  panelHandlers: TuiPanelHandlers;
}) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const frameHeight =
    process.platform === "win32" ? Math.max(1, rows - WINDOWS_RESERVED_FRAME_ROWS) : rows;
  const compaction = state.view.contextCompaction;
  const compacting = state.compactionActive || compaction?.state === "started";
  const busy = state.phase !== "idle" || compacting || state.view.activeTurnId !== undefined;
  // 压缩失败的 provider 原始错误必须进入 transcript 选中区；只有失败状态但没有错误文本时才用兜底文案。
  const compactionErrorText = compaction?.errorText?.trim();
  const compactionError =
    compaction?.state === "failed"
      ? compactionErrorText
        ? `${COMPACTION_FAILURE_TEXT}: ${compactionErrorText}`
        : COMPACTION_FAILURE_TEXT
      : undefined;
  const [transcriptMode, setTranscriptMode] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const activity =
    busy || state.view.contextPruning ? (
      <Box flexDirection="column">
        {!busy && state.view.contextPruning ? (
          <ContextPruningNotice status={state.view.contextPruning} />
        ) : null}
        {busy ? (
          <Spinner
            color={compacting ? TUI_THEME.compaction : undefined}
            message={compacting ? COMPACTION_SPINNER_MESSAGE : undefined}
            phase={state.phase}
            queued={state.queued}
          />
        ) : null}
        {busy && compacting && compaction !== undefined ? (
          <Box paddingX={1}>
            <Text color={TUI_THEME.compaction} wrap="truncate">
              {contextCompactionLabel(compaction)}
            </Text>
          </Box>
        ) : null}
      </Box>
    ) : null;
  useSyncExternalStore(
    selectionStore?.subscribe ?? NO_SUBSCRIBE,
    selectionStore?.getVersion ?? ZERO_VERSION,
  );
  const hasSelection = selectionStore?.hasSelection() ?? false;

  useEffect(() => {
    onExitReady?.(exit);
  }, [exit, onExitReady]);

  useEffect(() => {
    if (state.panel !== undefined) setCommandPaletteOpen(false);
  }, [state.panel]);

  useInput(
    (input, key) => {
      if (commandPaletteOpen && key.escape) return;
      if (onOpenSessions !== undefined && key.shift && key.downArrow) {
        onOpenSessions();
        return;
      }
      const shortcut = input.toLowerCase();
      if (
        onCopySelection !== undefined &&
        ((key.ctrl && key.shift && shortcut === "c") || (key.super && shortcut === "c"))
      ) {
        onCopySelection();
        return;
      }
      if (onSelectAll !== undefined && key.ctrl && key.shift && shortcut === "a") {
        onSelectAll();
        return;
      }
      if (onClearSelection !== undefined && key.escape && hasSelection) {
        onClearSelection();
        return;
      }
      if (key.ctrl && input === "o") {
        setTranscriptMode((current) => !current);
        return;
      }
      if (key.ctrl && input === "c" && busy) {
        onCancel();
        return;
      }
      if (key.escape && busy) onCancel();
    },
    { isActive: state.panel === undefined },
  );

  return (
    <SelectionContext.Provider value={selectionStore}>
      <MarkdownColumnsContext.Provider value={columns}>
        <Box flexDirection="column" height={frameHeight} width="100%">
          <VirtualTranscript
            compactionBoundaries={state.compactionBoundaries}
            compactionError={compactionError}
            transcriptMode={transcriptMode}
            localError={state.localError}
            modelConfigured={state.modelConfigured}
            pointerSource={pointerSource}
            setupStep={state.setupStep}
            view={state.view}
            workspaceRoot={state.targetWorkspaceRoot ?? workspaceRoot}
          />
          <QueuedPrompts prompts={state.queuedPrompts} />
          {activity}
          <NotificationLine notification={state.notifications.current} />
          <BackgroundSessions
            activeConversationId={state.activeConversationId}
            sessions={state.sessions}
          />
          {transcriptMode ? (
            <Box paddingX={1}>
              <Text dimColor wrap="truncate">
                Showing detailed transcript · ctrl+o to toggle
              </Text>
            </Box>
          ) : null}
          {state.panel === "model" ? (
            <ModelPicker
              close={panelHandlers.close}
              load={panelHandlers.loadModels}
              select={panelHandlers.selectModel}
            />
          ) : state.panel === "provider" ? (
            <ProviderPicker
              activate={panelHandlers.activateProvider}
              close={panelHandlers.close}
              load={panelHandlers.loadProviders}
              openForm={panelHandlers.loadProviderForm}
              save={panelHandlers.saveProvider}
            />
          ) : state.panel === "effort" ? (
            <EffortPicker
              close={() => panelHandlers.close()}
              load={panelHandlers.loadEffort}
              select={panelHandlers.selectEffort}
            />
          ) : state.panel === "sessions" ? (
            <SessionsPanel
              close={() => panelHandlers.close("resumed")}
              copyText={onCopyText}
              live={state.sessions}
              load={panelHandlers.loadSessions}
              remove={panelHandlers.deleteSession}
              resume={panelHandlers.resumeSession}
              stop={panelHandlers.stopSession}
            />
          ) : state.panel === "skills" ? (
            <SkillsPanel close={() => panelHandlers.close()} load={panelHandlers.loadSkills} />
          ) : state.panel === "mcp" ? (
            <McpPanel
              close={() => panelHandlers.close()}
              load={panelHandlers.loadMcp}
              reconnect={panelHandlers.reconnectMcp}
              setEnabled={panelHandlers.setMcpEnabled}
            />
          ) : state.panel === "status" ? (
            <StatusPanel
              account={state.authAccount}
              authAvailable={state.authAvailable}
              close={() => panelHandlers.close("status")}
              contextCompaction={state.view.contextCompaction}
              contextUsage={state.view.contextUsage}
              model={state.modelLabel}
              signedIn={state.authSignedIn}
              workspaceRoot={state.targetWorkspaceRoot ?? workspaceRoot}
            />
          ) : state.panel === "help" ? (
            <HelpPanel close={() => panelHandlers.close()} />
          ) : (
            <PromptInput
              allowEmptySubmit={state.setupStep === "api-key"}
              busy={busy}
              idleHint={
                state.secretPrompt ??
                (state.setupStep === undefined ? undefined : SETUP_HINTS[state.setupStep])
              }
              imageReader={
                state.setupStep === undefined && state.secretPrompt === undefined
                  ? imageReader
                  : undefined
              }
              onCommandPaletteChange={setCommandPaletteOpen}
              onCopyText={onCopyText}
              onPasteError={onPasteError}
              onSubmit={onSubmit}
              secret={state.setupStep === "api-key" || state.secretPrompt !== undefined}
              selectionActive={hasSelection}
            />
          )}
          <StatusLine
            botName={botName}
            contextUsage={state.view.contextUsage}
            model={state.modelLabel}
            phase={state.phase}
            reasoning={state.reasoningLabel}
            targetLabel={state.targetLabel}
            workspaceRoot={state.targetWorkspaceRoot ?? workspaceRoot}
          />
        </Box>
      </MarkdownColumnsContext.Provider>
    </SelectionContext.Provider>
  );
}
