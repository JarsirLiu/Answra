/**
 * 上下文视角的 transcript 读取面：压缩边界、保留用户消息与尾段消息只从这里取事实。
 *
 * 条目是唯一事实源；不读取任何旁路压缩状态，不决定何时压缩、不生成摘要、不写条目；
 * 切分统一按条目 `seq`，不按消息 ID 下标。
 */
import type {
  CompactionReason,
  ContextCompactionBoundary,
  ContextCompactionTrigger,
} from "@answra/shared";
import { foldSequencedSessionItems, type SessionItem } from "@answra/shared/schema";
import {
  attachModelContent,
  type ContextMessage,
  type SequencedContextMessage,
} from "./contextMessage";
import type { SessionItemStore } from "./itemStore";

/** 一次已完成摘要压缩的事实；`throughSeq` 是权威边界，`throughMessageId` 只给 UI 锚定。 */
export interface ContextCompactionRecord {
  id: string;
  /** 条目 `seq`，用于按时间排序。 */
  seq: number;
  createdAt: string;
  summary: string;
  /** 已摘要范围的最后一条条目 `seq`；之后的消息原样投影。 */
  throughSeq: number;
  /** 展示锚点；压缩条目没有锚点时退化为条目自身的 id，UI 会渲染成无锚定卡片。 */
  throughMessageId: string;
  retainedUserItemIds?: readonly string[];
  messageCount: number;
  omittedMessages?: number;
  summaryInputTruncated?: boolean;
  instructions?: string;
  trigger: ContextCompactionTrigger;
  reason?: CompactionReason;
}

/** 压缩后的模型上下文：保留原文的用户消息在前，摘要一条，尾段消息在后。 */
export interface ContextView {
  compaction?: ContextCompactionRecord;
  retained: readonly ContextMessage[];
  tail: readonly ContextMessage[];
}

/** 一次全量读取的结果：消息与最新压缩来自同一份条目快照。 */
export interface ContextFrame {
  messages: SequencedContextMessage[];
  compaction?: ContextCompactionRecord;
}

export interface SequencedMessagesOptions {
  /** 只读该 `seq` 之后的条目；缺省读取全部。 */
  afterSeq?: number;
}

export interface ContextTranscript {
  /** 最新一次完成压缩；没有时表示全部消息都是尾段。 */
  latestCompaction(conversationId: string): Promise<ContextCompactionRecord | undefined>;
  /** 折出的消息及其条目区间；`afterSeq` 用于只取压缩边界之后的尾段。 */
  sequencedMessages(
    conversationId: string,
    options?: SequencedMessagesOptions,
  ): Promise<SequencedContextMessage[]>;
  /** 模型上下文视图：摘要、保留的原文用户消息与尾段。 */
  contextView(conversationId: string): Promise<ContextView>;
  /** 一次全量读取同时给出消息与最新压缩；压缩判定与投影共用同一份事实。 */
  contextFrame(conversationId: string): Promise<ContextFrame>;
  /** 快照用的压缩边界投影；字段与共享快照的 `contextCompactionBoundaries` 一致。 */
  boundaries(conversationId: string): Promise<ContextCompactionBoundary[]>;
}

export interface ContextTranscriptOptions {
  items: SessionItemStore;
}

export function createContextTranscript({ items }: ContextTranscriptOptions): ContextTranscript {
  /** 一次读取游标与全部条目，折叠成消息并从同一份条目取最新压缩。 */
  async function readFrame(conversationId: string): Promise<ContextFrame> {
    const cursor = await items.readCursor(conversationId);
    const all = await items.readItems(conversationId);
    const compaction = latestCompactionOf(all);
    return {
      messages: attachModelContent(
        foldSequencedSessionItems(
          all,
          cursor?.openTurnId === undefined ? {} : { openTurnId: cursor.openTurnId },
        ),
        all,
      ),
      ...(compaction === undefined ? {} : { compaction }),
    };
  }

  /** 只读该 `seq` 之后的条目再折叠；用于取压缩边界之后的尾段。 */
  async function foldAfter(conversationId: string, afterSeq: number) {
    const cursor = await items.readCursor(conversationId);
    const read = await items.readItems(conversationId, { afterSeq });
    return attachModelContent(
      foldSequencedSessionItems(
        read,
        cursor?.openTurnId === undefined ? {} : { openTurnId: cursor.openTurnId },
      ),
      read,
    );
  }

  async function readCompactionItems(conversationId: string): Promise<ContextCompactionRecord[]> {
    const fromItems = await items.readItemsOfKind(conversationId, "compaction");
    return fromItems.map(recordOfCompactionItem).sort((left, right) => left.seq - right.seq);
  }

  return {
    async latestCompaction(conversationId) {
      return (await readCompactionItems(conversationId)).at(-1);
    },

    async sequencedMessages(conversationId, options = {}) {
      return options.afterSeq === undefined
        ? (await readFrame(conversationId)).messages
        : foldAfter(conversationId, options.afterSeq);
    },

    async contextView(conversationId) {
      const { messages, compaction } = await readFrame(conversationId);
      return {
        ...(compaction === undefined ? {} : { compaction }),
        retained: retainedMessages(messages, compaction),
        tail: tailMessages(messages, compaction),
      };
    },

    async contextFrame(conversationId) {
      return readFrame(conversationId);
    },

    async boundaries(conversationId) {
      return (await readCompactionItems(conversationId)).map(boundaryOf);
    },
  };
}

/** 从同一份条目里取 `seq` 最大的 compaction；条目已按 `seq` 升序时也无需全量排序。 */
function latestCompactionOf(items: readonly SessionItem[]): ContextCompactionRecord | undefined {
  let latest: ContextCompactionRecord | undefined;
  for (const item of items) {
    if (item.payload.kind !== "compaction") continue;
    const record = recordOfCompactionItem(item);
    if (latest === undefined || record.seq > latest.seq) latest = record;
  }
  return latest;
}

/** 尾段：边界之后的完整消息；没有压缩时就是全部消息。 */
function tailMessages(
  messages: readonly SequencedContextMessage[],
  compaction: ContextCompactionRecord | undefined,
): ContextMessage[] {
  if (compaction === undefined) return messages.map((entry) => entry.message);
  return messages
    .filter((entry) => entry.lastSeq > compaction.throughSeq)
    .map((entry) => entry.message);
}

/** 保留用户消息：按存储的条目 id 顺序取回；缺失的条目直接跳过。 */
function retainedMessages(
  messages: readonly SequencedContextMessage[],
  compaction: ContextCompactionRecord | undefined,
): ContextMessage[] {
  const ids = compaction?.retainedUserItemIds;
  if (ids === undefined || ids.length === 0) return [];
  const byId = new Map(messages.map((entry) => [entry.message.id, entry.message]));
  const retained: ContextMessage[] = [];
  for (const id of ids) {
    const message = byId.get(id);
    if (message !== undefined) retained.push(message);
  }
  return retained;
}

function recordOfCompactionItem(item: SessionItem): ContextCompactionRecord {
  if (item.payload.kind !== "compaction") {
    throw new Error(`不是 compaction 条目：${item.itemId}`);
  }
  const payload = item.payload;
  return {
    id: item.itemId,
    seq: item.seq,
    createdAt: item.createdAt,
    summary: payload.summary,
    throughSeq: payload.throughSeq,
    throughMessageId: payload.throughMessageId ?? item.itemId,
    ...(payload.retainedUserItemIds === undefined
      ? {}
      : { retainedUserItemIds: [...payload.retainedUserItemIds] }),
    messageCount: payload.messageCount,
    ...(payload.omittedMessages === undefined ? {} : { omittedMessages: payload.omittedMessages }),
    ...(payload.summaryInputTruncated ? { summaryInputTruncated: true } : {}),
    ...(payload.instructions === undefined ? {} : { instructions: payload.instructions }),
    trigger: payload.trigger,
    ...(payload.reason === undefined ? {} : { reason: payload.reason }),
  };
}

function boundaryOf(record: ContextCompactionRecord): ContextCompactionBoundary {
  return {
    id: record.id,
    throughMessageId: record.throughMessageId,
    createdAt: record.createdAt,
    summary: record.summary,
    summarizedMessages: record.messageCount,
    ...(record.instructions === undefined ? {} : { instructions: record.instructions }),
  };
}
