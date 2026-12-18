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
              if (actions.editorDisabled) return;
              // IME 预编辑中的 Esc 属于输入法（取消候选），不触发停止。
              if (event.key === "Escape") {
                if (event.nativeEvent.isComposing || !actions.stop) return;
                event.preventDefault();
                onStop?.();
                return;
              }
              if (event.key !== "Enter" || event.shiftKey) return;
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
          {/* 单按钮切换：发送（实底箭头）优先占按钮位；停止（实底方块）只在
              发送缺席时占位（运行中空草稿、在途提交）。停止让位给发送时，
              取消事实仍在（actions.stop），由输入框的 Esc 承接。 */}
          {actions.stop && !actions.submit && (
            <IconButton
              icon={Square}
              iconProps={{ fill: "currentColor" }}
              label={stopLabel}
              onClick={onStop}
              round
              size={actionSize}
              variant="primary"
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
