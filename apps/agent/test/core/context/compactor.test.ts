import type { ConversationMessage, ConversationSnapshot } from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import { ContextCompactor } from "../../../src/core/context/compaction/compactor";
import type { ContextTranscript } from "../../../src/core/transcript/contextTranscript";
import { createContextTranscript } from "../../../src/core/transcript/contextTranscript";
import type { SessionItemDraft } from "../../../src/core/transcript/itemStore";
import { MemorySessionItemStore } from "../../../src/core/transcript/memoryItemStore";
import { MemoryConversationStore } from "../../../src/core/transcript/memoryStore";

const TRIGGER_TOKENS = 750;
const SUMMARY_MAX_TOKENS = 4_000;

function message(id: string, text: string): ConversationMessage {
  return {
    id,
    role: "user",
    text,
    images: [],
    status: "complete",
  };
}

function userDraft(id: string, text: string): SessionItemDraft {
  return {
    itemId: id,
    status: "complete",
    createdAt: "2026-11-13T10:00:00.000Z",
    turnId: `turn-${id}`,
    payload: { kind: "user", text, images: [] },
  };
}

interface Harness {
  store: MemoryConversationStore;
  items: MemorySessionItemStore;
  transcript: ContextTranscript;
}

async function preparedHarness(): Promise<Harness> {
  const store = new MemoryConversationStore();
  await store.create("conversation-1");
  const items = new MemorySessionItemStore();
  await items.create("conversation-1");
  await appendUser(store, items, "m1", "旧需求");
  await appendUser(store, items, "m2", "保留需求");
  return { store, items, transcript: createTranscript(items) };
}

function createTranscript(items: MemorySessionItemStore) {
  return createContextTranscript({ items });
}

/** 生产注入的是 recorder 的窄写入口；测试用同一签名直接写条目。 */
function writeCompaction(items: MemorySessionItemStore) {
  return async (conversationId: string, draft: SessionItemDraft): Promise<void> => {
    await items.appendItems(conversationId, [draft]);
  };
}

async function appendUser(
  store: MemoryConversationStore,
  items: MemorySessionItemStore,
  id: string,
  text: string,
): Promise<void> {
  await store.appendUserMessage("conversation-1", message(id, text));
  await items.appendItems("conversation-1", [userDraft(id, text)]);
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: "conversation-1",
    getAccessToken: async () => "token",
    triggerTokens: TRIGGER_TOKENS,
    retainedUserTokens: 20_000,
    postCompactTarget: 20_000 + SUMMARY_MAX_TOKENS + 1,
    summaryInputLimit: 100_000,
    finalRequestTokens: TRIGGER_TOKENS,
    estimatedTokens: TRIGGER_TOKENS,
    prunedToolCallIds: [],
    ...overrides,
  };
}

describe("ContextCompactor", () => {
  it("uses the prepared final-request token estimate and publishes lifecycle boundaries", async () => {
    const { store, items, transcript } = await preparedHarness();
    await store.saveContextState("conversation-1", {
      usageAnchor: {
        inputTokens: 900,
        estimatedTokens: 600,
        coveredMessages: 1,
        createdAt: "2026-11-14T10:00:00.000Z",
      },
    });
    const snapshots: ConversationSnapshot[] = [];
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate: async () => "压缩后的摘要",
      onStatus: async (conversationId) => {
        snapshots.push(await store.load(conversationId));
      },
      now: () => new Date("2026-11-13T10:00:00.000Z"),
      createOperationId: () => "operation-1",
    });

    const compacted = await compactor.prepare(request());

    expect(compacted).toMatchObject({
      status: "compacted",
      summarizedMessages: 2,
      retainedUserMessages: 2,
    });
    expect(snapshots.map((snapshot) => snapshot.contextCompaction?.state)).toEqual([
      "started",
      "succeeded",
    ]);
    expect(snapshots[0]?.contextCompaction).toMatchObject({
      state: "started",
      reason: "threshold",
      estimatedTokens: TRIGGER_TOKENS,
      triggerTokens: TRIGGER_TOKENS,
    });
    expect((await store.load("conversation-1")).contextCompaction).toMatchObject({
      state: "succeeded",
      trigger: "auto",
      summarizedMessages: 2,
      finishedAt: "2026-11-13T10:00:00.000Z",
    });
    expect((await store.loadContextState("conversation-1"))?.usageAnchor).toBeUndefined();
    expect(await transcript.latestCompaction("conversation-1")).toMatchObject({
      id: "compaction:operation-1",
      summary: "压缩后的摘要",
      throughSeq: 2,
      throughMessageId: "m2",
      retainedUserItemIds: ["m1", "m2"],
      messageCount: 2,
      trigger: "auto",
    });
  });

  it("writes the compaction item while the conversation still has an active run", async () => {
    const { store, items, transcript } = await preparedHarness();
    await store.beginSessionTurn("conversation-1", {
      turnId: "turn-1",
      messageId: "run-1",
      userMessage: message("m3", "当前请求"),
      authorAgentId: "general",
    });
    await items.appendItems("conversation-1", [userDraft("m3", "当前请求")]);
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate: async () => "压缩后的摘要",
      createOperationId: () => "operation-1",
    });

    const compacted = await compactor.prepare(request());

    expect(compacted.status).toBe("compacted");
    expect((await store.load("conversation-1")).activeMessageId).toBe("run-1");
    expect(await transcript.latestCompaction("conversation-1")).toMatchObject({
      summary: "压缩后的摘要",
      throughSeq: 3,
      throughMessageId: "m3",
      retainedUserItemIds: ["m1", "m2", "m3"],
    });
  });

  it("records cancellation as aborted and writes no compaction item", async () => {
    const { store, items, transcript } = await preparedHarness();
    const controller = new AbortController();
    const before = await transcript.sequencedMessages("conversation-1");
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate: async ({ signal }) => {
        expect(signal).toBe(controller.signal);
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
      createOperationId: () => "operation-1",
    });

    const compacted = await compactor.prepare(request({ signal: controller.signal }));

    expect(compacted).toEqual({ status: "aborted" });
    expect((await store.load("conversation-1")).contextCompaction).toMatchObject({
      state: "aborted",
    });
    expect(await transcript.latestCompaction("conversation-1")).toBeUndefined();
    expect(await transcript.sequencedMessages("conversation-1")).toEqual(before);
  });

  it("publishes failure without writing a fake boundary", async () => {
    const { store, items, transcript } = await preparedHarness();
    const snapshots: ConversationSnapshot[] = [];
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate: async () => {
        throw new Error("摘要模型不可用");
      },
      onStatus: async (conversationId) => {
        snapshots.push(await store.load(conversationId));
      },
      createOperationId: () => "operation-1",
    });

    const compacted = await compactor.prepare(request());

    expect(compacted).toMatchObject({ status: "failed" });
    expect(snapshots.map((snapshot) => snapshot.contextCompaction?.state)).toEqual([
      "started",
      "failed",
    ]);
    expect((await store.load("conversation-1")).contextCompaction).toMatchObject({
      state: "failed",
      errorText: "摘要模型不可用",
    });
    expect(await transcript.latestCompaction("conversation-1")).toBeUndefined();
  });

  it("trips the failure breaker after three consecutive failures and allows manual bypass", async () => {
    const { store, items, transcript } = await preparedHarness();
    const generate = vi.fn(async () => {
      throw new Error("摘要失败");
    });
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate,
      now: () => new Date("2026-11-14T10:00:00.000Z"),
      createOperationId: () => "operation-1",
    });

    await expect(compactor.prepare(request())).resolves.toMatchObject({ status: "failed" });
    await expect(compactor.prepare(request())).resolves.toMatchObject({ status: "failed" });
    await expect(compactor.prepare(request())).resolves.toMatchObject({ status: "failed" });
    expect(generate).toHaveBeenCalledTimes(3);

    await expect(compactor.prepare(request())).resolves.toEqual({
      status: "skipped",
      reason: "breaker-open",
    });
    expect(generate).toHaveBeenCalledTimes(3);

    await expect(compactor.prepare(request({ bypassFailureBreaker: true }))).resolves.toMatchObject(
      { status: "failed" },
    );
    expect(generate).toHaveBeenCalledTimes(4);
  });

  it("clears the failure count after a successful compaction", async () => {
    const { store, items, transcript } = await preparedHarness();
    const generate = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("失败一"))
      .mockRejectedValueOnce(new Error("失败二"))
      .mockResolvedValueOnce("成功摘要");
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate,
      createOperationId: () => "operation-1",
    });

    await compactor.prepare(request());
    await compactor.prepare(request());
    await expect(compactor.prepare(request())).resolves.toMatchObject({ status: "compacted" });

    expect(
      (await store.loadContextState("conversation-1"))?.compactionFailureCount,
    ).toBeUndefined();
  });

  it("writes the compaction item through the injected funnel exactly once", async () => {
    const { store, items, transcript } = await preparedHarness();
    const writes: Array<{ conversationId: string; draft: SessionItemDraft }> = [];
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: async (conversationId, draft) => {
        writes.push({ conversationId, draft });
        await items.appendItems(conversationId, [draft]);
      },
      contextState: store,
      generate: async () => "压缩后的摘要",
      now: () => new Date("2026-11-13T10:00:00.000Z"),
      createOperationId: () => "operation-1",
    });

    await compactor.prepare(request());

    // 压缩条目只经注入的写入口落地：写条目、发布帧、推进游标由该入口的宿主实现一次完成。
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({
      conversationId: "conversation-1",
      draft: {
        itemId: "compaction:operation-1",
        status: "complete",
        createdAt: "2026-11-13T10:00:00.000Z",
        payload: expect.objectContaining({ kind: "compaction", throughSeq: 2 }),
      },
    });
  });

  it("does not request a token when no compaction is needed", async () => {
    const { store, items, transcript } = await preparedHarness();
    const getAccessToken = vi.fn(async () => "token");
    const generate = vi.fn(async () => "不应调用");
    const compactor = new ContextCompactor({
      transcript,
      appendCompactionItem: writeCompaction(items),
      contextState: store,
      generate,
      createOperationId: () => "operation-1",
    });

    await expect(
      compactor.prepare(request({ finalRequestTokens: TRIGGER_TOKENS - 1 })),
    ).resolves.toEqual({ status: "skipped", reason: "below-threshold" });

    expect(getAccessToken).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
});
