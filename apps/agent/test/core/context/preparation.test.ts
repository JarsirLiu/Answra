import {
  type ConversationMessage,
  type ConversationMessagePart,
  MANUAL_COMPACTION_INSTRUCTIONS_MAX_CHARS,
} from "@answra/shared";
import type { ModelMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import {
  type ContextBudgetPolicy,
  ContextLimitExceededError,
} from "../../../src/core/context/budget";
import {
  ContextCompactor,
  type ContextSummaryGenerator,
} from "../../../src/core/context/compaction/compactor";
import { buildCurrentTimeContext } from "../../../src/core/context/currentTime";
import { ContextPreparation } from "../../../src/core/context/preparation";
import type { ToolResultPruningPolicy } from "../../../src/core/context/pruning/policy";
import { PRUNED_TOOL_RESULT_TEXT } from "../../../src/core/context/pruning/prune";
import { estimateContextRequestTokens } from "../../../src/core/context/tokenEstimate";
import { READ_TOOL_NAME } from "../../../src/core/tool/names";
import type {
  ContextCompactionRecord,
  ContextTranscript,
} from "../../../src/core/transcript/contextTranscript";
import { createContextTranscript } from "../../../src/core/transcript/contextTranscript";
import type { SessionItemDraft } from "../../../src/core/transcript/itemStore";
import { MemorySessionItemStore } from "../../../src/core/transcript/memoryItemStore";
import { MemoryConversationStore } from "../../../src/core/transcript/memoryStore";
import { loadSnapshotWithBoundaries } from "../../../src/core/transcript/snapshot";

const SMALL_BUDGET: ContextBudgetPolicy = {
  maxInputTokens: 1_000,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 750,
  pruneAt: 500,
  pruneTarget: 100,
  minPruneSaving: 400,
  postCompactTarget: 800,
  retainedUserTokens: 200,
  summaryMaxTokens: 200,
};

const MODEL_REQUEST = {
  system: "x".repeat(3_000),
  messages: [],
};

const NO_PROTECTION: ToolResultPruningPolicy = {
  clearableToolNames: [READ_TOOL_NAME],
  protectedRecentResults: 0,
  protectedRecentMessages: 0,
};

const PRUNE_ONLY_BUDGET: ContextBudgetPolicy = {
  maxInputTokens: 2_950,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 2_000,
  pruneAt: 500,
  pruneTarget: 100,
  minPruneSaving: 400,
  postCompactTarget: 2_000,
  retainedUserTokens: 200,
  summaryMaxTokens: 500,
};

const REBUILD_BUDGET: ContextBudgetPolicy = {
  maxInputTokens: 2_950,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 1_250,
  pruneAt: 500,
  pruneTarget: 100,
  minPruneSaving: 400,
  postCompactTarget: 2_000,
  retainedUserTokens: 200,
  summaryMaxTokens: 500,
};

/**
 * 清理关闭时的长工具循环预算：ASCII 按 4 字符/token 估算，
 * system 48k 字符约 12k token，必须越过 compactAt 才会触发压缩。
 * 尾段预算刻意压到 `MIN_TAIL_TOKENS` 以下，确保整段工具循环都进入摘要。
 */
const TOOL_LOOP_BUDGET: ContextBudgetPolicy = {
  maxInputTokens: 20_000,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 10_000,
  pruneAt: 5_000,
  pruneTarget: 1_000,
  minPruneSaving: 400,
  postCompactTarget: 1_000,
  retainedUserTokens: 200,
  summaryMaxTokens: 500,
};

const CLEAR_TAIL_BUDGET: ContextBudgetPolicy = {
  maxInputTokens: 2_950,
  outputReserveTokens: 50,
  safetyTokens: 100,
  fixedOverheadTokens: 100,
  compactAt: 2_000,
  pruneAt: 500,
  pruneTarget: 10,
  minPruneSaving: 400,
  postCompactTarget: 40,
  retainedUserTokens: 200,
  summaryMaxTokens: 500,
};

/** 256k 容量基准数值，用于复现 91k 误压缩场景。 */
const REAL_CONTEXT_BUDGET: ContextBudgetPolicy = {
  maxInputTokens: 248_000,
  outputReserveTokens: 8_000,
  safetyTokens: 4_000,
  fixedOverheadTokens: 8_000,
  compactAt: 216_000,
  pruneAt: 172_000,
  pruneTarget: 40_000,
  minPruneSaving: 1,
  postCompactTarget: 100_000,
  retainedUserTokens: 20_000,
  summaryMaxTokens: 20_000,
};

function message(id: string, text: string): ConversationMessage {
  return {
    id,
    role: "user",
    text,
    images: [],
    status: "complete",
  };
}

async function preparedStore(): Promise<MemoryConversationStore> {
  const store = new MemoryConversationStore();
  await store.create("conversation-1");
  await store.appendUserMessage("conversation-1", message("m1", "旧需求"));
  await store.appendUserMessage("conversation-1", message("m2", "保留需求"));
  return store;
}

function preparation(
  store: MemoryConversationStore,
  options: {
    generate?: ContextSummaryGenerator;
    budget?: ContextBudgetPolicy;
    modelCapacityTokens?: () => number | undefined;
    toolResultPruning?: ToolResultPruningPolicy;
    pruneToolResults?: boolean;
    now?: () => Date;
  } = {},
): ContextPreparation {
  const items = new MemorySessionItemStore();
  // 内存实现的 create 同步建表；测试辅助函数保持同步以免改所有调用点。
  void items.create("conversation-1");
  const transcript = createTestTranscript(store, items);
  const compactor = new ContextCompactor({
    transcript,
    appendCompactionItem: async (conversationId, draft) => {
      await items.appendItems(conversationId, [draft]);
    },
    contextState: store,
    generate: options.generate ?? (async () => "压缩后的摘要"),
    ...(options.now ? { now: options.now } : {}),
  });
  harnesses.set(store, { transcript, items });
  const budget =
    options.budget ?? (options.modelCapacityTokens === undefined ? SMALL_BUDGET : undefined);
  return new ContextPreparation({
    compactor,
    contextStateStore: store,
    ...(budget === undefined ? {} : { budget }),
    ...(options.modelCapacityTokens === undefined
      ? {}
      : { modelCapacityTokens: options.modelCapacityTokens }),
    ...(options.toolResultPruning ? { toolResultPruning: options.toolResultPruning } : {}),
    pruneToolResults: options.pruneToolResults ?? true,
  });
}

interface TestHarness {
  transcript: ContextTranscript;
  items: MemorySessionItemStore;
}

const harnesses = new WeakMap<MemoryConversationStore, TestHarness>();

/** 最近一次压缩事实；测试从与 compactor 共享的 transcript 读。 */
function latestCompaction(
  store: MemoryConversationStore,
): Promise<ContextCompactionRecord | undefined> {
  const harness = harnesses.get(store);
  if (harness === undefined) throw new Error("测试未初始化 transcript");
  return harness.transcript.latestCompaction("conversation-1");
}

/** 直接写一条已完成的压缩条目，模拟“已经压缩过”的会话。 */
async function seedCompaction(
  store: MemoryConversationStore,
  throughMessageId: string,
): Promise<void> {
  const harness = harnesses.get(store);
  if (harness === undefined) throw new Error("测试未初始化 transcript");
  const messages = await harness.transcript.sequencedMessages("conversation-1");
  const anchor = messages.find((entry) => entry.message.id === throughMessageId);
  if (anchor === undefined) throw new Error(`找不到锚点消息：${throughMessageId}`);
  await harness.items.appendItems("conversation-1", [
    {
      itemId: `compaction:test:${throughMessageId}`,
      status: "complete",
      createdAt: TEST_ITEM_CREATED_AT,
      payload: {
        kind: "compaction",
        summary: "旧摘要",
        throughSeq: anchor.lastSeq,
        throughMessageId,
        messageCount: 2,
        trigger: "auto",
      },
    },
  ]);
}

const TEST_ITEM_CREATED_AT = "2026-11-13T10:00:00.000Z";

/**
 * 测试专用 transcript：把 ConversationStore 里的消息物化成真实条目，再交给生产读取面。
 *
 * 准备测试只关心编排，历史上直接往 store 里塞消息；如果另外造一套合成 `seq`，
 * 压缩条目拿到的仍是存储层从 1 开始的真实 `seq`，边界校验就会自相矛盾。
 * 所以这里把消息按首次读取写入条目，让消息与压缩条目共享同一个 `seq` 空间。
 *
 * 写入是单调的：只补尚未物化的消息，不重写已写条目；测试消息都在准备前定型。
 */
function createTestTranscript(
  store: MemoryConversationStore,
  items: MemorySessionItemStore,
): ContextTranscript {
  const base = createContextTranscript({ items });
  const materialized = new Map<string, Set<string>>();

  async function materialize(conversationId: string): Promise<void> {
    const snapshot = await store.load(conversationId);
    const done = materialized.get(conversationId) ?? new Set<string>();
    const drafts: SessionItemDraft[] = [];
    for (const message of snapshot.messages) {
      if (done.has(message.id)) continue;
      drafts.push(...itemDraftsOf(message));
      done.add(message.id);
    }
    if (drafts.length > 0) await items.appendItems(conversationId, drafts);
    materialized.set(conversationId, done);
  }

  return {
    async latestCompaction(conversationId) {
      await materialize(conversationId);
      return base.latestCompaction(conversationId);
    },
    async sequencedMessages(conversationId, options) {
      await materialize(conversationId);
      return base.sequencedMessages(conversationId, options);
    },
    async contextView(conversationId) {
      await materialize(conversationId);
      return base.contextView(conversationId);
    },
    async contextFrame(conversationId) {
      await materialize(conversationId);
      return base.contextFrame(conversationId);
    },
    async boundaries(conversationId) {
      await materialize(conversationId);
      return base.boundaries(conversationId);
    },
  };
}

/** 一条快照消息 → 若干终态条目；只用于测试夹具，因此不需要表达流式中间态。 */
function itemDraftsOf(message: ConversationMessage): SessionItemDraft[] {
  const base = { status: "complete" as const, createdAt: TEST_ITEM_CREATED_AT };
  if (message.role === "user") {
    return [
      {
        ...base,
        itemId: message.id,
        payload: { kind: "user", text: message.text, images: message.images },
      },
    ];
  }
  const drafts: SessionItemDraft[] = [];
  const parts = message.parts ?? [];
  for (const part of parts) {
    if (part.kind === "tool") {
      drafts.push({
        ...base,
        itemId: `${message.id}:${part.id}:call`,
        messageId: message.id,
        payload: {
          kind: "tool-call",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          ...(part.title === undefined ? {} : { title: part.title }),
          ...(part.input === undefined ? {} : { input: part.input }),
          ...(part.inputText === undefined ? {} : { inputText: part.inputText }),
        },
      });
      const outcome = toolOutcomeOf(part.state);
      if (outcome === undefined) continue;
      drafts.push({
        ...base,
        itemId: `${message.id}:${part.id}:result`,
        messageId: message.id,
        payload: {
          kind: "tool-result",
          toolCallId: part.toolCallId,
          outcome,
          ...(part.output === undefined ? {} : { output: part.output }),
          ...(part.errorText === undefined ? {} : { errorText: part.errorText }),
        },
      });
      continue;
    }
    drafts.push({
      ...base,
      itemId: `${message.id}:${part.id}`,
      messageId: message.id,
      payload: { kind: part.kind, text: part.text },
    });
  }
  // 没有 part 的助手占位消息也要有一条条目，否则最后一条消息会从边界里消失。
  if (drafts.length === 0) {
    drafts.push({
      ...base,
      itemId: `${message.id}:text`,
      messageId: message.id,
      payload: { kind: "text", text: message.text },
    });
  }
  return drafts;
}

function toolOutcomeOf(
  state: Extract<ConversationMessagePart, { kind: "tool" }>["state"],
): "output" | "error" | "denied" | undefined {
  if (state === "completed") return "output";
  if (state === "failed") return "error";
  if (state === "denied") return "denied";
  return undefined;
}

function toolResult(value: string, toolCallId: string): ModelMessage {
  return {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId,
        toolName: READ_TOOL_NAME,
        output: { type: "text", value },
      },
    ],
  };
}

function toolText(message: ModelMessage | undefined): string {
  if (message?.role !== "tool") throw new Error("expected tool message");
  const part = message.content[0];
  if (part?.type !== "tool-result" || part.output.type !== "text") {
    throw new Error("expected text tool result");
  }
  return part.output.value;
}

describe("ContextPreparation", () => {
  it("compacts from the final request estimate and rebuilds before returning", async () => {
    const store = await preparedStore();
    const rebuild = vi.fn(async () => ({ system: "small", messages: [] }));

    const result = await preparation(store).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: MODEL_REQUEST,
      rebuild,
    });

    expect(rebuild).toHaveBeenCalledOnce();
    expect(result).toEqual({ system: "small", messages: [] });
    expect(await latestCompaction(store)).toMatchObject({
      throughMessageId: "m2",
      retainedUserItemIds: ["m1", "m2"],
    });
  });

  it("keeps compaction boundaries monotonic across repeated compactions", async () => {
    const store = await preparedStore();
    const generate = vi.fn<ContextSummaryGenerator>(async () => "压缩后的摘要");
    const prep = preparation(store, { generate });
    const request = () =>
      prep.prepareRequest({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: MODEL_REQUEST,
        rebuild: async () => ({ system: "small", messages: [] }),
      });

    await request();
    const first = await latestCompaction(store);
    if (first === undefined) throw new Error("第一次压缩没有写条目");

    await store.appendUserMessage("conversation-1", message("m3", "第一次压缩之后的新需求"));
    await request();
    const second = await latestCompaction(store);
    if (second === undefined) throw new Error("第二次压缩没有写条目");

    // 多轮长程的关键不变量：边界只前进、摘要条数只累加、保留用户消息不重复。
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(second.throughSeq).toBeGreaterThan(first.throughSeq);
    expect(second.messageCount).toBeGreaterThan(first.messageCount);
    expect(second.retainedUserItemIds).toEqual(["m1", "m2", "m3"]);
    expect(new Set(second.retainedUserItemIds).size).toBe(second.retainedUserItemIds?.length ?? 0);
    // 第二次只压新增消息；每次压缩都调一次摘要模型，不因旧实报额外多压。
    expect(generate).toHaveBeenCalledTimes(2);

    // 边界必须能投影给宿主（TUI 的压缩行只读这份数据，不回读 context state）。
    const harness = harnesses.get(store);
    if (harness === undefined) throw new Error("测试未初始化 transcript");
    const boundaries = await harness.transcript.boundaries("conversation-1");
    expect(boundaries).toHaveLength(2);
    expect(boundaries.at(-1)).toMatchObject({
      throughMessageId: second.throughMessageId,
      summary: "压缩后的摘要",
      summarizedMessages: second.messageCount,
    });

    // 宿主（TUI）只消费快照：边界必须由快照叠加进 `contextCompactionBoundaries`。
    const snapshot = await loadSnapshotWithBoundaries(store, harness.transcript, "conversation-1");
    expect(snapshot.contextCompactionBoundaries?.map((item) => item.id)).toEqual(
      boundaries.map((item) => item.id),
    );
    expect(snapshot.contextCompactionBoundaries?.at(-1)?.summary).toBe("压缩后的摘要");
  });

  it("keeps the post-compaction projection order after a second compaction", async () => {
    const store = await preparedStore();
    const prep = preparation(store);
    const request = () =>
      prep.prepareRequest({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: MODEL_REQUEST,
        rebuild: async () => ({ system: "small", messages: [] }),
      });

    await request();
    await store.appendUserMessage("conversation-1", message("m3", "第二次压缩前的需求"));
    await request();

    const harness = harnesses.get(store);
    if (harness === undefined) throw new Error("测试未初始化 transcript");
    const view = await harness.transcript.contextView("conversation-1");

    // 投影顺序固定为「保留用户消息 → 摘要 → 尾段」，多轮压缩不能打乱它。
    expect(view.retained.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
    expect(view.tail).toEqual([]);
    expect(view.compaction).toMatchObject({ messageCount: 3 });
  });

  it("auto-compacts a long tool loop when tool result pruning is disabled", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation-1");
    await store.beginSessionTurn("conversation-1", {
      turnId: "turn-1",
      messageId: "run-1",
      authorAgentId: "general",
      userMessage: message("m1", "修复这个 bug"),
    });
    for (let index = 0; index < 8; index += 1) {
      const toolCallId = `call-${index}`;
      await store.applySessionStreamEvent("conversation-1", "run-1", {
        type: "tool-call",
        toolCallId,
        toolName: READ_TOOL_NAME,
        input: { path: `src/file-${index}.ts` },
      });
      await store.applySessionStreamEvent("conversation-1", "run-1", {
        type: "tool-result",
        toolCallId,
        output: `文件内容 ${index} ${"y".repeat(300)}`,
      });
    }
    const generate = vi.fn<ContextSummaryGenerator>(async ({ prompt }) => {
      // 生产默认不清理工具结果，摘要输入必须直接承载原始工具输出。
      expect(prompt).toContain("文件内容 7");
      expect(prompt).toContain("文件内容 0");
      return "长工具循环摘要";
    });

    const result = await preparation(store, {
      generate,
      pruneToolResults: false,
      // 清理关闭时长工具循环更要靠摘要收敛；预算按 ASCII 4 字符/token 估算对齐。
      budget: TOOL_LOOP_BUDGET,
    }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(48_000), messages: [] },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    expect(result).toEqual({ system: "small", messages: [] });
    expect(generate).toHaveBeenCalledOnce();
    expect(await latestCompaction(store)).toMatchObject({
      throughMessageId: "run-1",
      retainedUserItemIds: ["m1"],
    });
    // 清理关闭时不写清理水印，压缩仍必须给出可用边界。
    expect((await store.loadContextState("conversation-1"))?.prunedToolCallIds).toBeUndefined();
  });

  it("auto-compacts a single user turn while its tool loop is still running", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation-1");
    await store.beginSessionTurn("conversation-1", {
      turnId: "turn-1",
      messageId: "run-1",
      authorAgentId: "general",
      userMessage: message("m1", "修复这个 bug"),
    });
    for (let index = 0; index < 6; index += 1) {
      const toolCallId = `call-${index}`;
      await store.applySessionStreamEvent("conversation-1", "run-1", {
        type: "tool-call",
        toolCallId,
        toolName: READ_TOOL_NAME,
        input: { path: `src/file-${index}.ts` },
      });
      await store.applySessionStreamEvent("conversation-1", "run-1", {
        type: "tool-result",
        toolCallId,
        output: `文件内容 ${index}`,
      });
    }
    const generate = vi.fn<ContextSummaryGenerator>(async ({ prompt }) => {
      expect(prompt).toContain("文件内容 5");
      return "工具循环摘要";
    });
    const rebuild = vi.fn(async () => ({ system: "small", messages: [] }));

    const result = await preparation(store, { generate }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(4_000), messages: [] },
      rebuild,
    });

    expect(result).toEqual({ system: "small", messages: [] });
    expect(generate).toHaveBeenCalledOnce();
    expect(rebuild).toHaveBeenCalledOnce();
    expect(await latestCompaction(store)).toMatchObject({
      throughMessageId: "run-1",
      retainedUserItemIds: ["m1"],
    });
  });

  it("summarizes the transcript with the merged pruning watermark", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation-1");
    await store.beginSessionTurn("conversation-1", {
      turnId: "turn-1",
      messageId: "run-1",
      authorAgentId: "general",
      userMessage: message("m1", "读取文件"),
    });
    await store.applySessionStreamEvent("conversation-1", "run-1", {
      type: "tool-call",
      toolCallId: "call-1",
      toolName: READ_TOOL_NAME,
      input: { path: "src/file.ts" },
    });
    await store.applySessionStreamEvent("conversation-1", "run-1", {
      type: "tool-result",
      toolCallId: "call-1",
      output: "RAW_OLD_RESULT",
    });
    await store.saveContextState("conversation-1", {
      prunedToolCallIds: ["call-1"],
    });
    const generate = vi.fn<ContextSummaryGenerator>(async ({ prompt }) => {
      expect(prompt).toContain(`[工具结果] ${PRUNED_TOOL_RESULT_TEXT}`);
      expect(prompt).toContain("src/file.ts");
      expect(prompt).not.toContain("RAW_OLD_RESULT");
      return "清理后摘要";
    });

    const result = await preparation(store, { generate }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    expect(result.status).toBe("compacted");
    expect(generate).toHaveBeenCalledOnce();
  });

  it("summarizes newly pruned tool results instead of the raw transcript", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation-1");
    await store.beginSessionTurn("conversation-1", {
      turnId: "turn-1",
      messageId: "run-1",
      authorAgentId: "general",
      userMessage: message("m1", "读取文件"),
    });
    for (let index = 0; index < 6; index += 1) {
      const toolCallId = `call-${index}`;
      await store.applySessionStreamEvent("conversation-1", "run-1", {
        type: "tool-call",
        toolCallId,
        toolName: READ_TOOL_NAME,
        input: { path: `src/file-${index}.ts` },
      });
      await store.applySessionStreamEvent("conversation-1", "run-1", {
        type: "tool-result",
        toolCallId,
        output: `RAW_RESULT_${index}`,
      });
    }
    const generate = vi.fn<ContextSummaryGenerator>(async ({ prompt }) => {
      expect(prompt).toContain(PRUNED_TOOL_RESULT_TEXT);
      expect(prompt).toContain("src/file-0.ts");
      expect(prompt).not.toContain("RAW_RESULT_0");
      return "清理后摘要";
    });
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await preparation(store, {
      generate,
      toolResultPruning: NO_PROTECTION,
    }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(4_000), messages },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    expect(result.status).toBe("compacted");
    expect(generate).toHaveBeenCalledOnce();
    expect((await store.loadContextState("conversation-1"))?.prunedToolCallIds).toEqual([
      ...Array.from({ length: 6 }, (_, index) => `call-${index}`),
    ]);
  });

  it("protects retained user messages and the summary when trimming the rebuilt request", async () => {
    const store = await preparedStore();
    const rebuilt = {
      system: "",
      messages: [
        { role: "user" as const, content: "原始需求一" },
        { role: "user" as const, content: "原始需求二" },
        { role: "user" as const, content: "压缩摘要" },
        { role: "user" as const, content: `旧尾段${"t".repeat(2_000)}` },
        { role: "assistant" as const, content: `旧回复${"a".repeat(2_000)}` },
        { role: "user" as const, content: "当前请求" },
      ],
    };

    const result = await preparation(store, { budget: CLEAR_TAIL_BUDGET }).recoverRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [] },
      rebuild: async () => rebuilt,
    });

    expect(result?.messages.map((message) => message.content)).toEqual([
      "原始需求一",
      "原始需求二",
      "压缩摘要",
      "当前请求",
    ]);
  });

  it("trims the oldest complete turn when compaction cannot reduce the request", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "不应调用");
    const prep = preparation(store, { generate });
    await seedCompaction(store, "m2");
    const messages: ModelMessage[] = [
      { role: "user", content: "o".repeat(400) },
      { role: "assistant", content: "a".repeat(400) },
      { role: "user", content: "current" },
    ];

    const result = await prep.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(3_000), messages },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(result.messages).toEqual([{ role: "user", content: "current" }]);
    expect(generate).not.toHaveBeenCalled();
  });

  it("fails closed when the current request alone exceeds the input limit", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "不应调用");
    const prep = preparation(store, { generate });
    await seedCompaction(store, "m2");

    await expect(
      prep.prepareRequest({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: { system: "x".repeat(3_500), messages: [] },
        rebuild: async () => {
          throw new Error("不应重建");
        },
      }),
    ).rejects.toBeInstanceOf(ContextLimitExceededError);

    expect(generate).not.toHaveBeenCalled();
  });

  it("truncates the current user message instead of sending a reminder-only request", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => {
      throw new Error("prompt has 1244745 tokens");
    });
    const messages: ModelMessage[] = [
      { role: "user", content: `先看这段历史。${"a".repeat(8_000)}` },
      { role: "assistant", content: "b".repeat(8_000) },
      {
        role: "user",
        content: [
          { type: "text", text: buildCurrentTimeContext({ now: new Date(0), timeZone: "UTC" }) },
        ],
      },
    ];

    // 压缩失败后仍要保住当前用户消息；时间提醒不能变成唯一的内容。
    const result = await preparation(store, { generate }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "sys", messages },
      rebuild: async () => {
        throw new Error("摘要失败时不应重建");
      },
    });

    expect(generate).toHaveBeenCalledOnce();
    expect(result.messages[0]?.role).toBe("user");
    expect(JSON.stringify(result.messages[0])).toContain("[内容因上下文上限被截断]");
    expect(result.system).toContain("[上下文超限：已省略或截断较早内容");
  });

  it("prunes old tool results before compaction and skips rebuild below the compaction line", async () => {
    const store = await preparedStore();
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );
    const rebuild = vi.fn(async () => ({ system: "", messages: [] }));
    const prep = preparation(store, { toolResultPruning: NO_PROTECTION });
    await seedCompaction(store, "m2");

    const result = await prep.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages },
      rebuild,
    });

    expect(toolText(result.messages[0])).toBe(PRUNED_TOOL_RESULT_TEXT);
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("keeps the original request when pruning saves less than the threshold", async () => {
    const store = await preparedStore();
    const messages = [toolResult("small".repeat(8), "call-1")];
    const rebuild = vi.fn(async () => ({ system: "", messages: [] }));

    const result = await preparation(store, {
      budget: PRUNE_ONLY_BUDGET,
      toolResultPruning: NO_PROTECTION,
    }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(2_000), messages },
      rebuild,
    });

    expect(result.messages).toBe(messages);
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("prunes again after compaction rebuild restores the full tool results", async () => {
    const store = await preparedStore();
    // 尾段保留以 transcript 为准：请求里的工具结果不会进摘要，必须让会话本身也超过尾段预算，
    // 否则新策略会正确判定“没有可摘要的消息”而跳过一次无意义的压缩。
    await store.appendUserMessage("conversation-1", message("big", "x".repeat(8_000)));
    const generate = vi.fn(async () => "压缩后的摘要");
    const messages = Array.from({ length: 5 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );
    const rebuilt = { system: "x".repeat(5_000), messages };
    const rebuild = vi.fn(async () => rebuilt);

    const result = await preparation(store, {
      budget: REBUILD_BUDGET,
      generate,
      toolResultPruning: NO_PROTECTION,
    }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(5_000), messages },
      rebuild,
    });

    expect(generate).toHaveBeenCalledOnce();
    expect(rebuild).toHaveBeenCalledOnce();
    expect(result.messages.map(toolText)).toEqual(
      Array.from({ length: 5 }, () => PRUNED_TOOL_RESULT_TEXT),
    );
  });

  it("uses the usage anchor overlay to reach the prune trigger below the raw estimate", async () => {
    const store = await preparedStore();
    const messages = Array.from({ length: 3 }, (_, index) =>
      toolResult("r".repeat(640), `call-${index}`),
    );
    const request = { system: "", messages };
    const estimatedTokens = estimateContextRequestTokens(request);
    await store.saveContextState("conversation-1", {
      usageAnchor: {
        // 固定偏移把原始估算抬到 pruneAt 之上；实报差额不随内容规模放大。
        inputTokens: estimatedTokens + 100,
        estimatedTokens,
        coveredMessages: messages.length,
        createdAt: "2026-11-14T10:00:00.000Z",
      },
    });

    const result = await preparation(store, {
      budget: PRUNE_ONLY_BUDGET,
      toolResultPruning: NO_PROTECTION,
    }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: request,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(result.messages.map(toolText)).toEqual(
      Array.from({ length: 3 }, () => PRUNED_TOOL_RESULT_TEXT),
    );
  });

  it("saves the latest step usage as the next anchor after a completed run", async () => {
    const store = await preparedStore();
    const preparationInstance = preparation(store, { budget: PRUNE_ONLY_BUDGET });
    const result = await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    await preparationInstance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 123,
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    expect(await store.loadContextState("conversation-1")).toMatchObject({
      usageAnchor: {
        inputTokens: 123,
        estimatedTokens: estimateContextRequestTokens(result),
        coveredMessages: 1,
      },
    });
  });

  it("records the measurement of the latest step that reported usage", async () => {
    const store = await preparedStore();
    const previousAnchor = {
      inputTokens: 500,
      estimatedTokens: 400,
      coveredMessages: 1,
      createdAt: "2026-11-14T10:00:00.000Z",
    };
    await store.saveContextState("conversation-1", {
      usageAnchor: previousAnchor,
    });
    const preparationInstance = preparation(store, { budget: PRUNE_ONLY_BUDGET });
    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    await preparationInstance.recordStepFinished("conversation-1", {
      index: 1,
      anchorInputTokens: 999,
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    expect((await store.loadContextState("conversation-1"))?.usageAnchor).toMatchObject({
      inputTokens: 999,
    });
  });

  it("commits the anchor from a durable turn-finished without a run-state event", async () => {
    const store = await preparedStore();
    const preparationInstance = preparation(store, { budget: PRUNE_ONLY_BUDGET });
    const result = await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    await preparationInstance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 321,
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    expect(await store.loadContextState("conversation-1")).toMatchObject({
      usageAnchor: {
        inputTokens: 321,
        estimatedTokens: estimateContextRequestTokens(result),
        coveredMessages: 1,
      },
    });
  });

  it("keeps a step measurement committed before a durable turn is aborted", async () => {
    const store = await preparedStore();
    const preparationInstance = preparation(store, { budget: PRUNE_ONLY_BUDGET });
    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 321,
    });

    await preparationInstance.recordTurnFinished("conversation-1", "aborted");

    expect(await store.loadContextState("conversation-1")).toMatchObject({
      usageAnchor: { inputTokens: 321 },
    });
  });

  it("persists provider usage as soon as a request finishes", async () => {
    const store = await preparedStore();
    const preparationInstance = preparation(store, { budget: PRUNE_ONLY_BUDGET });
    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    await preparationInstance.recordRequestUsage("conversation-1", 2_700);

    expect((await store.loadContextState("conversation-1"))?.usage?.usedTokens).toBe(2_700);
    expect((await store.load("conversation-1")).contextUsage?.usedTokens).toBe(2_700);
  });

  it("keeps the latest successful request as the anchor and the display on the last request", async () => {
    const store = await preparedStore();
    const preparationInstance = preparation(store, { budget: REAL_CONTEXT_BUDGET });
    const request = { system: "", messages: [{ role: "user" as const, content: "hi" }] };
    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: request,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordRequestUsage("conversation-1", 26_000);
    await preparationInstance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 26_000,
    });

    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: request,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordRequestUsage("conversation-1", 651_448);
    await preparationInstance.recordStepFinished("conversation-1", {
      index: 1,
      anchorInputTokens: 651_448,
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    const state = await store.loadContextState("conversation-1");
    expect(state?.usage?.usedTokens).toBe(651_448);
    expect(state?.usageAnchor?.inputTokens).toBe(651_448);
  });

  it("replaces the anchor with the latest step's measurement", async () => {
    const store = await preparedStore();
    const preparationInstance = preparation(store, { budget: PRUNE_ONLY_BUDGET });
    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "first", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordRequestUsage("conversation-1", 321);
    await preparationInstance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 321,
    });

    const secondRequest = {
      system: "second",
      messages: [{ role: "user" as const, content: "hi" }],
    };
    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: secondRequest,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordRequestUsage("conversation-1", 999);
    await preparationInstance.recordStepFinished("conversation-1", {
      index: 1,
      anchorInputTokens: 999,
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    expect(await store.loadContextState("conversation-1")).toMatchObject({
      usageAnchor: {
        inputTokens: 999,
        estimatedTokens: estimateContextRequestTokens(secondRequest),
        coveredMessages: 1,
      },
      usage: { usedTokens: 999, source: "provider" },
    });
  });

  it("does not compact when the provider measurement plus tail stays below the trigger", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "不应压缩");
    const rebuild = vi.fn(async () => ({ system: "small", messages: [] }));
    // 原始估算 1000 已越过 compactAt(750)，但 provider 实报 200 + 尾段 200 只有 400。
    const covered = { role: "user" as const, content: "x".repeat(3_200) };
    const tail = { role: "user" as const, content: "y".repeat(800) };
    await store.saveContextState("conversation-1", {
      usageAnchor: {
        inputTokens: 200,
        estimatedTokens: estimateContextRequestTokens({ system: "", messages: [covered] }),
        coveredMessages: 1,
        createdAt: "2026-12-03T00:00:00.000Z",
      },
    });

    const result = await preparation(store, { budget: SMALL_BUDGET, generate }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [covered, tail] },
      rebuild,
    });

    expect(generate).not.toHaveBeenCalled();
    expect(rebuild).not.toHaveBeenCalled();
    expect(result.messages).toEqual([covered, tail]);
    expect((await store.loadContextState("conversation-1"))?.compaction).toBeUndefined();
  });

  it("does not treat the display-only provider usage as the judgment anchor", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "压缩后的摘要");
    const instance = preparation(store, { budget: SMALL_BUDGET, generate });
    const opening = { role: "user" as const, content: "hi" };

    await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [opening] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    // 展示用 usage 只服务状态行；判定只认 step 结算提交的 usage 锚点。
    await instance.recordRequestUsage("conversation-1", 900);

    const result = await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [opening] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(generate).not.toHaveBeenCalled();
    expect(result.messages).toEqual([opening]);
    expect((await store.loadContextState("conversation-1"))?.usage).toMatchObject({
      usedTokens: 900,
      source: "provider",
    });
  });

  it("does not reuse a measurement taken before compaction on the next step", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "压缩后的摘要");
    const prep = preparation(store, { generate });
    const tiny = { system: "", messages: [{ role: "user" as const, content: "hi" }] };
    const prepare = () =>
      prep.prepareRequest({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: tiny,
        rebuild: async () => tiny,
      });

    await prepare();
    // provider 实报 900，超过 compactAt=750；该实报属于压缩前的投影。
    await prep.recordStepFinished("conversation-1", { index: 0, anchorInputTokens: 900 });
    await prepare();
    expect(generate).toHaveBeenCalledOnce();

    // 压缩后才写入的新消息；下一步没有 provider 实报，只能依赖本地估算。
    await store.appendUserMessage("conversation-1", message("m3", "压缩后的新需求"));
    await prepare();

    // 压缩改变了投影，压缩前的实报不得继续充当新请求的判定下界。
    expect(generate).toHaveBeenCalledOnce();
  });

  it("reuses a step measurement on the next step of the same turn", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "压缩后的摘要");
    const instance = preparation(store, { budget: SMALL_BUDGET, generate });
    const opening = { role: "user" as const, content: "hi" };

    await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [opening] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    // 只结算 step 实报，不写展示用量：下一步在同一 Turn 内也必须能读到。
    await instance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 900,
    });

    const rebuild = vi.fn(async () => ({ system: "small", messages: [] }));
    const result = await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [opening] },
      rebuild,
    });

    expect(generate).toHaveBeenCalledOnce();
    expect(rebuild).toHaveBeenCalledOnce();
    expect(result).toEqual({ system: "small", messages: [] });
  });

  it("does not report a stale step measurement as the compacting request's measured tokens", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "压缩后的摘要");
    const instance = preparation(store, { budget: SMALL_BUDGET, generate });
    const opening = { role: "user" as const, content: "hi" };

    await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [opening] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await instance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 120,
    });

    // 前缀与锚点不一致：上一次实测只属于旧请求，不能当成这份大请求的「实报」展示。
    const changed = { role: "user" as const, content: "changed" };
    const huge = { role: "user" as const, content: "x".repeat(4_000) };
    await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [changed, huge] },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    const compaction = (await store.loadContextState("conversation-1"))?.compaction;
    expect(compaction?.state).toBe("succeeded");
    expect(compaction?.estimatedTokens).toBeGreaterThan(750);
    expect(compaction?.measuredTokens).toBeUndefined();
  });

  it("does not treat a post-compaction rebuilt usage as a provider lower bound", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "不应压缩");
    await store.saveContextState("conversation-1", {
      usage: {
        contextWindow: 1_050,
        usedTokens: 900,
        updatedAt: "2026-12-04T00:00:00.000Z",
        source: "compaction",
      },
    });

    await preparation(store, { budget: SMALL_BUDGET, generate }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [{ role: "user", content: "hi" }] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(generate).not.toHaveBeenCalled();
  });

  it("reuses the committed measurement instead of scaling the whole next request", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "不应压缩");
    const preparationInstance = preparation(store, {
      budget: REAL_CONTEXT_BUDGET,
      generate,
    });
    const system = "x".repeat(4_000);
    const opening = { role: "user" as const, content: "hi" };

    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system, messages: [opening] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordStepFinished("conversation-1", {
      index: 0,
      anchorInputTokens: 91_050,
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    // 第二轮：锚点实报 91k + 约 75k 的旧工具结果 = 166k，仍低于 216k 触发点。
    const toolCall = toolResult("r".repeat(300_000), "call-1");
    const next = { system, messages: [opening, toolCall] };
    const result = await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: next,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(generate).not.toHaveBeenCalled();
    expect(result.messages).toEqual([opening, toolCall]);
    expect((await store.loadContextState("conversation-1"))?.compaction).toBeUndefined();
  });

  it("keeps the persisted anchor when a run completes without usage", async () => {
    const store = await preparedStore();
    const messages = Array.from({ length: 3 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );
    const request = { system: "x".repeat(600), messages };
    const estimatedTokens = estimateContextRequestTokens(request);
    await store.saveContextState("conversation-1", {
      usageAnchor: {
        inputTokens: estimatedTokens * 2,
        estimatedTokens,
        coveredMessages: messages.length,
        createdAt: "2026-11-14T10:00:00.000Z",
      },
    });
    const preparationInstance = preparation(store, {
      budget: PRUNE_ONLY_BUDGET,
      toolResultPruning: NO_PROTECTION,
    });

    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: request,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    await preparationInstance.recordTurnFinished("conversation-1", "completed");

    expect((await store.loadContextState("conversation-1"))?.usageAnchor).toMatchObject({
      inputTokens: estimatedTokens * 2,
      coveredMessages: messages.length,
    });
  });

  it("uses the endpoint model capacity when no fixed budget is provided", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "压缩后的摘要");

    const result = await preparation(store, {
      modelCapacityTokens: () => 10_000,
      generate,
    }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(40_000), messages: [] },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    expect(generate).toHaveBeenCalledOnce();
    expect(result).toEqual({ system: "small", messages: [] });
  });

  it("does not publish estimated context usage before a model response", async () => {
    const store = await preparedStore();
    const onStatus = vi.fn();
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await preparation(store, { toolResultPruning: NO_PROTECTION }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages },
      rebuild: async () => {
        throw new Error("不应重建");
      },
      onStatus,
    });

    const state = await store.loadContextState("conversation-1");
    const snapshot = await store.load("conversation-1");
    expect(state?.usage).toMatchObject({
      contextWindow: 1_050,
    });
    expect(state?.usage).toMatchObject({
      usedTokens: estimateContextRequestTokens(result),
      source: "estimate",
    });
    expect(state?.pruning).toMatchObject({ trigger: "auto", prunedCount: expect.any(Number) });
    expect(state?.pruning?.savedTokens).toBeGreaterThan(0);
    expect(snapshot.contextUsage).toEqual(state?.usage);
    expect(snapshot.contextPruning).toEqual(state?.pruning);
    expect(onStatus).toHaveBeenCalledOnce();
  });

  it("keeps the latest provider usage when preparing the next request", async () => {
    const store = await preparedStore();
    const instance = preparation(store, { toolResultPruning: NO_PROTECTION });
    const inputUsage = {
      contextWindow: 1_050,
      usedTokens: 417,
      updatedAt: "2026-11-19T10:00:00.000Z",
      source: "provider" as const,
    };
    await store.saveContextState("conversation-1", { usage: inputUsage });

    await instance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "x".repeat(600), messages: [] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect((await store.loadContextState("conversation-1"))?.usage).toEqual(inputUsage);
  });

  it("clears a previous pruning status when the next request does not prune", async () => {
    const store = await preparedStore();
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );
    const preparationInstance = preparation(store, { toolResultPruning: NO_PROTECTION });

    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    expect((await store.loadContextState("conversation-1"))?.pruning).toBeDefined();

    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect((await store.loadContextState("conversation-1"))?.pruning).toBeUndefined();
  });

  it("keeps pruned results cleared on the next request instead of pruning them again", async () => {
    const store = await preparedStore();
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );
    const preparationInstance = preparation(store, { toolResultPruning: NO_PROTECTION });
    const request = { system: "", messages };

    const first = await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: request,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });
    expect(first.messages.map(toolText)).toEqual(
      Array.from({ length: 6 }, () => PRUNED_TOOL_RESULT_TEXT),
    );
    expect((await store.loadContextState("conversation-1"))?.pruning).toMatchObject({
      prunedCount: 6,
    });

    const second = await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: request,
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(second.messages.map(toolText)).toEqual(
      Array.from({ length: 6 }, () => PRUNED_TOOL_RESULT_TEXT),
    );
    const state = await store.loadContextState("conversation-1");
    expect(state?.pruning).toBeUndefined();
    expect(state?.prunedToolCallIds).toEqual(
      Array.from({ length: 6 }, (_, index) => `call-${index}`),
    );
  });

  it("prunes only the results added after the previous batch", async () => {
    const store = await preparedStore();
    const oldMessages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `old-${index}`),
    );
    const newMessages = Array.from({ length: 6 }, (_, index) =>
      toolResult("n".repeat(400), `new-${index}`),
    );
    const preparationInstance = preparation(store, { toolResultPruning: NO_PROTECTION });

    await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: oldMessages },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    const result = await preparationInstance.prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [...oldMessages, ...newMessages] },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(result.messages.map(toolText)).toEqual(
      Array.from({ length: 12 }, () => PRUNED_TOOL_RESULT_TEXT),
    );
    const state = await store.loadContextState("conversation-1");
    expect(state?.pruning).toMatchObject({ prunedCount: 6 });
    expect(state?.prunedToolCallIds).toEqual([
      ...Array.from({ length: 6 }, (_, index) => `old-${index}`),
      ...Array.from({ length: 6 }, (_, index) => `new-${index}`),
    ]);
  });

  it("keeps tool results untouched when cleaning is disabled", async () => {
    const store = await preparedStore();
    const messages = Array.from({ length: 6 }, (_, index) =>
      toolResult("r".repeat(400), `call-${index}`),
    );

    const result = await preparation(store, {
      toolResultPruning: NO_PROTECTION,
      pruneToolResults: false,
    }).prepareRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages },
      rebuild: async () => {
        throw new Error("不应重建");
      },
    });

    expect(result.messages).toEqual(messages);
    expect((await store.loadContextState("conversation-1"))?.pruning).toBeUndefined();
  });

  it("compacts on demand below the automatic threshold and reports refreshed usage", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "手动压缩摘要");
    const rebuilt = { system: "small", messages: [] };
    const rebuild = vi.fn(async () => rebuilt);

    const result = await preparation(store, { generate }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild,
    });

    expect(result).toEqual({
      status: "compacted",
      usage: expect.objectContaining({
        usedTokens: estimateContextRequestTokens(rebuilt),
      }),
    });
    expect(generate).toHaveBeenCalledOnce();
    expect(rebuild).toHaveBeenCalledOnce();
    expect((await store.load("conversation-1")).messages).toHaveLength(2);
    expect(await latestCompaction(store)).toMatchObject({
      throughMessageId: "m2",
    });
    expect((await store.loadContextState("conversation-1"))?.compaction).toMatchObject({
      state: "succeeded",
      trigger: "manual",
    });
  });

  it("replaces old provider usage with the post-compaction estimate", async () => {
    const store = await preparedStore();
    const rebuilt = { system: "small", messages: [] };
    const previousUsage = {
      contextWindow: 1_050,
      usedTokens: 212_300,
      source: "provider" as const,
      updatedAt: "2026-11-19T10:00:00.000Z",
    };
    await store.saveContextState("conversation-1", {
      usage: previousUsage,
    });

    const result = await preparation(store, { generate: async () => "压缩后的摘要" }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild: async () => rebuilt,
    });

    expect(result).toEqual({
      status: "compacted",
      usage: expect.objectContaining({
        usedTokens: estimateContextRequestTokens(rebuilt),
        source: "compaction",
      }),
    });
    expect((await store.loadContextState("conversation-1"))?.usage).toMatchObject({
      usedTokens: estimateContextRequestTokens(rebuilt),
      source: "compaction",
    });
  });

  it("clears every clearable tool result in the compaction tail without protecting recent ones", async () => {
    const store = await preparedStore();
    const rebuilt = {
      system: "",
      messages: Array.from({ length: 6 }, (_, index) =>
        toolResult("r".repeat(400), `call-${index}`),
      ),
    };

    const result = await preparation(store, {
      budget: CLEAR_TAIL_BUDGET,
    }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages: [] },
      rebuild: async () => rebuilt,
    });

    expect(result.status).toBe("compacted");
    const state = await store.loadContextState("conversation-1");
    expect(state?.pruning).toMatchObject({ prunedCount: 6 });
    expect(state?.prunedToolCallIds).toEqual(
      Array.from({ length: 6 }, (_, index) => `call-${index}`),
    );
  });

  it("does not trim to the post-compaction target when manual summary generation fails", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => {
      throw new Error("模型不支持 temperature");
    });
    const modelRequest = {
      system: "x".repeat(6_000),
      messages: [
        { role: "user" as const, content: "旧上下文" },
        { role: "assistant" as const, content: "a".repeat(2_400) },
        { role: "user" as const, content: "当前问题" },
      ],
    };
    const originalEstimate = estimateContextRequestTokens(modelRequest);

    const result = await preparation(store, { budget: REBUILD_BUDGET, generate }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest,
      rebuild: async () => {
        throw new Error("摘要失败时不应重建");
      },
    });

    expect(result).toMatchObject({
      status: "failed",
      errorText: "模型不支持 temperature",
      usage: { usedTokens: originalEstimate, source: "estimate" },
    });
    expect(await latestCompaction(store)).toBeUndefined();
    expect(generate).toHaveBeenCalledOnce();
  });

  it("passes one-shot manual instructions into the summary prompt", async () => {
    const store = await preparedStore();
    const generate = vi.fn<ContextSummaryGenerator>(async () => "偏重迁移决定的摘要");

    const result = await preparation(store, { generate }).compactNow({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild: async () => ({ system: "small", messages: [] }),
      compactionInstructions: "  重点保留数据库迁移决定  ",
    });

    expect(result.status).toBe("compacted");
    const prompt = generate.mock.calls[0]?.[0]?.prompt ?? "";
    expect(prompt).toContain("重点保留数据库迁移决定");
    expect(prompt).not.toContain("  重点保留数据库迁移决定  ");
    expect((await latestCompaction(store))?.instructions).toBe("重点保留数据库迁移决定");
  });

  it("fails closed before calling the model when manual instructions are too long", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => "不应调用");

    await expect(
      preparation(store, { generate }).compactNow({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: { system: "small", messages: [] },
        rebuild: async () => ({ system: "small", messages: [] }),
        compactionInstructions: "x".repeat(MANUAL_COMPACTION_INSTRUCTIONS_MAX_CHARS + 1),
      }),
    ).rejects.toThrow(`压缩指令不能超过 ${MANUAL_COMPACTION_INSTRUCTIONS_MAX_CHARS} 个字符`);
    expect(generate).not.toHaveBeenCalled();
    expect((await store.loadContextState("conversation-1"))?.compaction).toBeUndefined();
  });

  it("returns the rebuilt request only when provider recovery actually compacts", async () => {
    const store = await preparedStore();
    const rebuilt = { system: "small", messages: [] };

    const result = await preparation(store).recoverRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild: async () => rebuilt,
    });

    expect(result).toEqual(rebuilt);
    expect((await store.loadContextState("conversation-1"))?.compaction).toMatchObject({
      state: "succeeded",
      trigger: "auto",
    });
  });

  it("bypasses the automatic failure breaker for provider recovery", async () => {
    const store = await preparedStore();
    const retryAt = "2026-11-14T10:05:00.000Z";
    await store.saveContextState("conversation-1", {
      compactionFailureCount: 3,
      compactionRetryAt: retryAt,
    });
    const generate = vi.fn(async () => "恢复后的摘要");

    const result = await preparation(store, {
      generate,
      now: () => new Date("2026-11-14T10:00:00.000Z"),
    }).recoverRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    expect(generate).toHaveBeenCalledOnce();
    expect(result).toBeDefined();
  });

  it("returns the trimmed request when compaction fails but the request shrank", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => {
      throw new Error("摘要失败");
    });
    const messages: ModelMessage[] = [
      { role: "user", content: "a".repeat(4_000) },
      { role: "assistant", content: "b".repeat(4_000) },
      { role: "user", content: "current" },
    ];

    const result = await preparation(store, {
      budget: SMALL_BUDGET,
      generate,
    }).recoverRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "", messages },
      rebuild: async () => ({ system: "", messages }),
    });

    expect(result?.messages).toEqual([{ role: "user", content: "current" }]);
  });

  it("declines provider recovery and counts the failure when compaction fails", async () => {
    const store = await preparedStore();
    const generate = vi.fn(async () => {
      throw new Error("摘要失败");
    });

    const result = await preparation(store, { generate }).recoverRequest({
      conversationId: "conversation-1",
      getAccessToken: async () => "token",
      modelRequest: { system: "small", messages: [] },
      rebuild: async () => ({ system: "small", messages: [] }),
    });

    expect(result).toBeUndefined();
    expect(await store.loadContextState("conversation-1")).toMatchObject({
      compactionFailureCount: 1,
      compaction: { state: "failed", trigger: "auto" },
    });
  });

  it("compacts a single pending user message on demand", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation-1");
    await store.appendUserMessage("conversation-1", message("m1", "只有一条"));
    const generate = vi.fn(async () => "单条摘要");
    const rebuild = vi.fn(async () => ({ system: "small", messages: [] }));

    await expect(
      preparation(store, { generate }).compactNow({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: { system: "small", messages: [] },
        rebuild,
      }),
    ).resolves.toEqual({ status: "compacted", usage: expect.any(Object) });

    expect(generate).toHaveBeenCalledOnce();
    expect(rebuild).toHaveBeenCalledOnce();
    expect(await latestCompaction(store)).toMatchObject({
      throughMessageId: "m1",
      retainedUserItemIds: ["m1"],
    });
  });

  it("skips manual compaction when the checkpoint already covers the transcript", async () => {
    const store = new MemoryConversationStore();
    await store.create("conversation-1");
    await store.appendUserMessage("conversation-1", message("m1", "已压缩"));
    const generate = vi.fn(async () => "不应调用");
    const prep = preparation(store, { generate });
    await seedCompaction(store, "m1");

    await expect(
      prep.compactNow({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: { system: "small", messages: [] },
        rebuild: async () => {
          throw new Error("不应重建");
        },
      }),
    ).resolves.toEqual({ status: "skipped", reason: "insufficient-messages" });

    expect(generate).not.toHaveBeenCalled();
  });

  it("bypasses the automatic failure breaker without counting a manual failure", async () => {
    const store = await preparedStore();
    const retryAt = "2026-11-14T10:05:00.000Z";
    await store.saveContextState("conversation-1", {
      compactionFailureCount: 3,
      compactionRetryAt: retryAt,
    });
    const generate = vi.fn(async () => {
      throw new Error("摘要失败");
    });

    await expect(
      preparation(store, {
        generate,
        now: () => new Date("2026-11-14T10:00:00.000Z"),
      }).compactNow({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: { system: "small", messages: [] },
        rebuild: async () => ({ system: "small", messages: [] }),
      }),
    ).resolves.toEqual({ status: "failed", errorText: "摘要失败", usage: expect.any(Object) });

    expect(generate).toHaveBeenCalledOnce();
    expect(await store.loadContextState("conversation-1")).toMatchObject({
      compactionFailureCount: 3,
      compactionRetryAt: retryAt,
      compaction: { state: "failed", trigger: "manual" },
    });
  });

  it("reports an aborted manual compaction without counting a failure", async () => {
    const store = await preparedStore();
    const controller = new AbortController();
    const generate = vi.fn(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });

    await expect(
      preparation(store, { generate }).compactNow({
        conversationId: "conversation-1",
        getAccessToken: async () => "token",
        modelRequest: { system: "small", messages: [] },
        rebuild: async () => ({ system: "small", messages: [] }),
        signal: controller.signal,
      }),
    ).resolves.toEqual({ status: "aborted" });

    expect(await store.loadContextState("conversation-1")).toMatchObject({
      compaction: { state: "aborted", trigger: "manual" },
    });
    expect(
      (await store.loadContextState("conversation-1"))?.compactionFailureCount,
    ).toBeUndefined();
  });
});
