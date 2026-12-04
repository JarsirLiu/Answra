import type { ConversationMessagePart } from "@answra/shared";
import { type ReactNode, useMemo } from "react";
import { resolveToolCallRenderer } from "../tool-call";
import type { ToolCallPart } from "../tool-call/toolCallPart";
import { MessageProcess } from "./MessageProcess";
import styles from "./MessageTimeline.module.css";
import { summarizeProcess } from "./processSummary";
import { TextResponse } from "./TextResponse";
import { ThinkingReasoning } from "./ThinkingReasoning";

export type MessageTimelineSegment =
  | { kind: "text"; key: string; text: string; streaming: boolean }
  | { kind: "reasoning"; key: string; text: string; streaming: boolean }
  | { kind: "tool"; key: string; part: ToolCallPart };

interface MessageTimelineProps {
  parts: readonly ConversationMessagePart[];
  thinking: boolean;
  thinkingMs?: number;
  /** 本条消息仍在流式输出；完成前不折叠过程，保证用户看到实时进展。 */
  streaming?: boolean;
}

export type TextSegment = Extract<MessageTimelineSegment, { kind: "text" }>;

/** 完成态要么按原顺序全量渲染，要么折叠过程、只留最终正文。 */
export type MessageTimelineModel =
  | { readonly kind: "full"; readonly segments: readonly MessageTimelineSegment[] }
  | {
      readonly kind: "folded";
      readonly processSegments: readonly MessageTimelineSegment[];
      readonly finalText: TextSegment;
    };

/**
 * 完成态只有“存在工具调用”时才折叠：纯思考消息继续由 ThinkingReasoning 自己收起，
 * 没有最终正文的失败轮也不折叠，避免把错误过程藏起来。
 */
export function buildMessageTimeline(
  parts: readonly ConversationMessagePart[],
  active: boolean,
): MessageTimelineModel {
  const segments = groupMessageParts(parts);
  if (active) return { kind: "full", segments };

  const finalTextIndex = lastTextIndex(segments);
  const finalText = finalTextIndex >= 0 ? segments[finalTextIndex] : undefined;
  if (finalText?.kind !== "text") return { kind: "full", segments };

  const processSegments = segments.filter((_, index) => index !== finalTextIndex);
  if (!processSegments.some((segment) => segment.kind === "tool")) {
    return { kind: "full", segments };
  }
  return { kind: "folded", processSegments, finalText };
}

/** Renders one assistant body in event order: thinking, text, and tool cards. */
export function MessageTimeline({
  parts,
  thinking,
  thinkingMs,
  streaming = false,
}: MessageTimelineProps) {
  // 完成消息的 parts 引用稳定，缓存避免父组件每次重渲染都重跑分组和摘要。
  const view = useMemo(() => {
    const model = buildMessageTimeline(parts, thinking || streaming);
    if (model.kind === "full") return { kind: "full" as const, model };
    return {
      kind: "folded" as const,
      model,
      summary: summarizeProcess(
        model.processSegments.flatMap((segment) => (segment.kind === "tool" ? [segment.part] : [])),
      ),
    };
  }, [parts, thinking, streaming]);

  if (view.kind === "folded") {
    return (
      <div className={styles.timeline}>
        <MessageProcess summary={view.summary}>
          {renderSegments(view.model.processSegments, {
            thinking: false,
            thinkingMs,
            expandReasoning: true,
          })}
        </MessageProcess>
        <TextResponse text={view.model.finalText.text} />
      </div>
    );
  }

  const { segments } = view.model;
  const lastReasoningIndex = lastIndexOfKind(segments, "reasoning");
  const hasReasoning = lastReasoningIndex >= 0;

  return (
    <div className={styles.timeline}>
      {thinking && !hasReasoning ? (
        <ThinkingReasoning durationMs={thinkingMs} reasoning="" thinking />
      ) : null}
      {renderSegments(segments, { thinking, thinkingMs })}
    </div>
  );
}

/** Groups adjacent text/reasoning parts while preserving tool boundaries and event order. */
export function groupMessageParts(
  parts: readonly ConversationMessagePart[],
): MessageTimelineSegment[] {
  const segments: MessageTimelineSegment[] = [];
  for (const part of parts) {
    if (part.kind === "tool") {
      segments.push({ kind: "tool", key: part.id, part });
      continue;
    }
    const last = segments.at(-1);
    if (last && last.kind === part.kind) {
      const separator = last.kind === "reasoning" && last.text && part.text ? "\n\n" : "";
      last.text += separator + part.text;
      last.streaming = last.streaming || part.state === "streaming";
      continue;
    }
    segments.push({
      kind: part.kind,
      key: part.id,
      text: part.text,
      streaming: part.state === "streaming",
    });
  }
  return segments;
}

function renderSegments(
  segments: readonly MessageTimelineSegment[],
  {
    thinking,
    thinkingMs,
    expandReasoning = false,
  }: { thinking: boolean; thinkingMs?: number; expandReasoning?: boolean },
): ReactNode[] {
  const lastReasoningIndex = lastIndexOfKind(segments, "reasoning");

  return segments.map((segment, index) => {
    if (segment.kind === "tool") {
      const ToolRenderer = resolveToolCallRenderer(segment.part.toolName);
      return <ToolRenderer key={segment.key} part={segment.part} />;
    }
    if (segment.kind === "reasoning") {
      const active = thinking && index === lastReasoningIndex;
      if (!segment.text && !active) return null;
      return (
        <ThinkingReasoning
          defaultOpen={expandReasoning}
          durationMs={index === lastReasoningIndex ? thinkingMs : undefined}
          key={segment.key}
          reasoning={segment.text}
          thinking={active}
        />
      );
    }
    if (!segment.text.trim()) return null;
    return <TextResponse key={segment.key} text={segment.text} />;
  });
}

function lastIndexOfKind(
  segments: readonly MessageTimelineSegment[],
  kind: MessageTimelineSegment["kind"],
): number {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index]?.kind === kind) return index;
  }
  return -1;
}

/** 最后一段非空正文；完成态把它作为唯一可见回复。 */
function lastTextIndex(segments: readonly MessageTimelineSegment[]): number {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment?.kind === "text" && segment.text.trim()) return index;
  }
  return -1;
}
