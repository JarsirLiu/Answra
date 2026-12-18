import { ArrowUp, LoaderCircle, Plus, Square } from "lucide-react";
import type { FormEvent, ReactNode, RefObject } from "react";
import { IconButton } from "../controls/IconButton";
import type { SurfaceButtonSize } from "../controls/SurfaceButton";
import { type ComposerState, resolveComposerActions } from "./composerAction";
import "./ConversationComposer.css";

interface ConversationComposerProps {
  value: string;
  placeholder: string;
  inputLabel: string;
  state: ComposerState;
  compact?: boolean;
  stopLabel?: string;
  children?: ReactNode;
  leadingAction?: ReactNode;
  liveContent?: ReactNode;
  showAttachmentButton?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onValueChange?: (value: string) => void;
  onPasteImages?: (files: File[]) => void;
  onAddAttachment?: () => void;
  onSubmit?: () => void;
  onStop?: () => void;
}

export function ConversationComposer({
  value,
  placeholder,
  inputLabel,
  state,
  compact = false,
  stopLabel = "停止回复",
  children,
  leadingAction,
  liveContent,
  showAttachmentButton = true,
  inputRef,
  onValueChange,
  onPasteImages,
  onAddAttachment,
  onSubmit,
  onStop,
}: ConversationComposerProps) {
  const actions = resolveComposerActions(state);
  // 动作钮尺寸走 --control-* 档：常规面板 md、紧凑弹窗 sm，不再自设像素值。
  const actionSize: SurfaceButtonSize = compact ? "sm" : "md";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actions.submit && !actions.submit.disabled) onSubmit?.();
  }

  return (
    <form
      className={`conversation-composer input-surface${compact ? " is-compact" : ""}`}
      onSubmit={handleSubmit}
    >
      {children}
      <div className="conversation-composer-editor">
        {liveContent ?? (
          <textarea
            aria-label={inputLabel}
            disabled={actions.editorDisabled}
            onChange={(event) => onValueChange?.(event.target.value)}
            onKeyDown={(event) => {
              if (actions.editorDisabled || event.key !== "Enter" || event.shiftKey) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files).filter((file) =>
                file.type.startsWith("image/"),
              );
              if (files.length) {
                event.preventDefault();
                onPasteImages?.(files);
              }
            }}
            placeholder={placeholder}
            ref={inputRef}
            rows={1}
            value={value}
          />
        )}
      </div>
      <div className="conversation-composer-footer">
        <div className="conversation-composer-leading">
          {leadingAction}
          {showAttachmentButton && (
            <IconButton
              disabled={actions.editorDisabled || !onAddAttachment}
              icon={Plus}
              label="添加附件"
              onClick={onAddAttachment}
              round
              size={actionSize}
            />
          )}
        </div>
        <div className="conversation-composer-actions">
          {/* 停止键与回复条/语音条同一图标语言（实心方块）；作为唯一动作时是
              实底主操作，与发送并存时降为描边 ghost 次操作，主操作只有发送。 */}
          {actions.stop && (
            <IconButton
              icon={Square}
              iconProps={{ fill: "currentColor" }}
              label={stopLabel}
              onClick={onStop}
              round
              size={actionSize}
              variant={actions.stop.emphasis === "primary" ? "primary" : "outline"}
            />
          )}
          {actions.submit && (
            <IconButton
              aria-busy={actions.submit.busy}
              disabled={actions.submit.disabled}
              icon={actions.submit.busy ? LoaderCircle : ArrowUp}
              iconProps={
                actions.submit.busy ? { className: "conversation-composer-spinner" } : undefined
              }
              label="发送消息"
              round
              size={actionSize}
              type="submit"
              variant="primary"
            />
          )}
        </div>
      </div>
    </form>
  );
}
