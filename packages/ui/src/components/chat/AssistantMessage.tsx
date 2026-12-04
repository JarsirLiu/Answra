import type { ConversationMessagePart } from "@answra/shared";
import { type ReactNode, useMemo } from "react";
import styles from "./AssistantMessage.module.css";
import { MessageActions } from "./MessageActions";
import { buildMessageTimeline, MessageTimeline } from "./MessageTimeline";

interface AssistantMessageProps {
  /** 按事件顺序排列的正文/思维链/工具 part；传入后优先于 content/reasoning。 */
  parts?: readonly ConversationMessagePart[];
  /** 模型思维链（reasoning part），流式更新；可能为空。 */
  reasoning?: string;
  /** 正文内容；可能为空（思考阶段）。 */
  content?: string;
  /** 思考阶段：思维链仍在流出且回答正文未开始。 */
  thinking?: boolean;
  /** 本条消息仍在流式输出：操作条延迟到回复完毕后出现。 */
  streaming?: boolean;
  /** 思考耗时（毫秒）。 */
  thinkingMs?: number;
  /** 回复完成时间，用于操作条的时间显示。 */
  sentAt?: Date;
  /** 操作条回调。 */
  onCopy?: (text: string) => void;
  onVote?: (vote: "up" | "down" | null) => void;
  onReply?: () => void;
  onFork?: () => void;
  /** 朗读本条正文；缺省时操作条不出现「朗读」。 */
  onAloud?: (text: string) => void;
  /** 追加的自定义部件（如工具调用卡片），按顺序排在正文之后。 */
  children?: ReactNode;
}

/**
 * AI 消息的统一容器：思考、正文、工具等部件按序纵向排布，
 * 用统一的 6px 间距自然衔接；回复完毕后自动显示操作条。
 */
export function AssistantMessage({
  parts,
  reasoning,
  content,
  thinking = false,
  streaming = false,
  thinkingMs,
  sentAt,
  onCopy,
  onVote,
  onReply,
  onFork,
  onAloud,
  children,
}: AssistantMessageProps) {
  const timelineParts = useMemo(
    () => parts ?? legacyParts(content, reasoning),
    [parts, content, reasoning],
  );
  const model = useMemo(
    () => buildMessageTimeline(timelineParts, thinking || streaming),
    [timelineParts, thinking, streaming],
  );
  // 折叠时操作条只拿最终正文，与屏幕上可见内容一致。
  const text = (
    model.kind === "folded" ? model.finalText.text : textFromParts(timelineParts)
  ).trim();
  const done = !thinking && !streaming && Boolean(text);
  return (
    <div className={styles.stack}>
      <MessageTimeline
        parts={timelineParts}
        streaming={streaming}
        thinking={thinking}
        thinkingMs={thinkingMs}
      />
      {children}
      {done ? (
        <MessageActions
          onAloud={onAloud ? () => onAloud(text) : undefined}
          onCopy={onCopy}
          onFork={onFork}
          onReply={onReply}
          onVote={onVote}
          sentAt={sentAt}
          text={text}
        />
      ) : null}
    </div>
  );
}

function legacyParts(
  content: string | undefined,
  reasoning: string | undefined,
): ConversationMessagePart[] {
  const parts: ConversationMessagePart[] = [];
  if (reasoning)
    parts.push({ id: "legacy-reasoning", kind: "reasoning", text: reasoning, state: "completed" });
  if (content) parts.push({ id: "legacy-text", kind: "text", text: content, state: "completed" });
  return parts;
}

function textFromParts(parts: readonly ConversationMessagePart[]): string {
  return parts
    .filter(
      (part): part is Extract<ConversationMessagePart, { kind: "text" }> => part.kind === "text",
    )
    .map((part) => part.text)
    .join("");
}
