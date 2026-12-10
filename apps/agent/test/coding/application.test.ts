import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import {
  CODING_AGENT_ID,
  type CodingHost,
  SessionFrameBus,
  startCodingHost,
} from "@answra/agent/composition";
import type { LiveFrame, SessionFrame } from "@answra/shared/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingAgentInput } from "../../src/bots/coding/agent";
import type { CodingBot } from "../../src/bots/coding/bot";
import { CODING_POLICY } from "../../src/bots/coding/policy";
import { CodingApplication } from "../../src/coding/application";
import type { AgentExecutor } from "../../src/core/agent/definition";
import type { AgentRuntime } from "../../src/core/agent/runtime";
import { probeImage } from "../../src/core/image/probe";
import { type StepRunner, sessionId } from "../../src/core/session/contracts";
import { createContextTranscript } from "../../src/core/transcript/contextTranscript";
import type { SessionItemStore } from "../../src/core/transcript/itemStore";
import { MemorySessionItemStore } from "../../src/core/transcript/memoryItemStore";
import { MemoryConversationStore } from "../../src/core/transcript/memoryStore";
import { SqliteConversationStore } from "../../src/core/transcript/persistence/sqlite/sqliteConversationStore";
import { pngBytes, samplePngDataUrl, toDataUrl } from "../core/image/fixtures";

type RecordedRequest = {
  messages: Array<{ role: string; content: unknown }>;
  tools?: unknown;
  authorization?: string;
};

const ACCESS_TOKEN = "coding-access-token";

function endpoint(port: number) {
  return { baseUrl: `http://127.0.0.1:${port}/v1`, model: "text.chat" };
}

function streamBody(text: string): string {
  return [
    `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text.chat", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "thinking", content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text.chat", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

function toolCallBody(name: string, input: unknown): string {
  return [
    `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text.chat", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text.chat", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

describe("CLI coding host", () => {
  let server: Server;
  let requests: RecordedRequest[];
  let frames: SessionFrame[];
  let live: LiveFrame[];
  let host: CodingHost;
  let holdResponse = false;
  let responseGate: Promise<void> | undefined;
  let respond: ((call: number) => string) | undefined;

  beforeEach(async () => {
    requests = [];
    frames = [];
    live = [];
    holdResponse = false;
    responseGate = undefined;
    respond = undefined;
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        messages?: Array<{ role: string; content: unknown }>;
        tools?: unknown;
      };
      requests.push({
        messages: parsed.messages ?? [],
        tools: parsed.tools,
        authorization: request.headers.authorization,
      });
      if (holdResponse) return;
      if (responseGate) await responseGate;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(respond?.(requests.length) ?? streamBody("已读取"));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not bind");

    host = startCodingHost({
      workspaceRoot: "D:/coding-workspace",
    });
    host.sessionFrames.subscribe({
      onFrame: (frame) => frames.push(frame),
      onLiveFrame: (frame) => live.push(frame),
    });
    host.runtime.configure({ chat: endpoint(address.port), answer: endpoint(address.port) });
  });

  afterEach(async () => {
    host?.dispose();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it("runs the dedicated coding bot with its own prompt, tools, and snapshot", async () => {
    const created = await host.runtime.createConversation("coding-session");
    expect(created.activeAgentId).toBe(CODING_AGENT_ID);
    expect(created.participantAgentIds).toEqual([CODING_AGENT_ID]);

    const { turnId, snapshot } = await host.runtime.send(
      "coding-session",
      { text: "读取 README 并概述结构", images: [] },
      ACCESS_TOKEN,
    );
    expect(snapshot.activeTurnId).toBe(turnId);
    // live 帧的 messageId 仍是该 Turn 的首条 assistant 消息 id。
    const messageId = snapshot.messages.at(-1)?.id;
    expect(snapshot.activeMessageId).toBe(messageId);
    await host.runtime.waitForTurn("coding-session", turnId);

    const final = await host.runtime.getSnapshot("coding-session");
    expect(final.messages.map((message) => [message.role, message.text, message.status])).toEqual([
      ["user", "读取 README 并概述结构", "complete"],
      ["assistant", "已读取", "complete"],
    ]);
    expect(final.activeMessageId).toBeUndefined();

    const body = JSON.stringify(requests.at(-1));
    expect(body).toContain("命令行编码助手");
    expect(body).toContain("当前工作目录：D:/coding-workspace");
    expect(body).toContain("Read");
    expect(body).toContain("Grep");
    expect(body).toContain("Edit");
    expect(body).toContain("RunCommand");
    expect(body).not.toContain("WriteStdin");
    expect(body).not.toContain("通用 AI 助手");
    expect(requests.at(-1)?.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(
      live.some((frame) => frame.messageId === messageId && frame.event.type === "text-delta"),
    ).toBe(true);
  });

  it("publishes durable and live frames through the coding host bus", async () => {
    const frames: SessionFrame[] = [];
    const live: LiveFrame[] = [];
    host.sessionFrames.subscribe({
      onFrame: (frame) => frames.push(frame),
      onLiveFrame: (frame) => live.push(frame),
    });

    await host.runtime.createConversation("coding-frames");
    const { turnId } = await host.runtime.send(
      "coding-frames",
      { text: "读取 README", images: [] },
      ACCESS_TOKEN,
    );
    await host.runtime.waitForTurn("coding-frames", turnId);

    expect(frames.map((frame, index) => frame.seq - index)).toEqual(
      frames.map(() => frames[0]?.seq ?? 0),
    );
    expect(frames[0]?.event.type).toBe("session-item");
    expect(frames.at(-1)).toMatchObject({
      event: { type: "session-item", item: { payload: { kind: "turn-end" } } },
    });
    expect(live.length).toBeGreaterThan(0);
  });

  it("uses the injected frame bus instead of creating a private one", () => {
    const bus = new SessionFrameBus();
    const injected = startCodingHost({ sessionFrames: bus });
    try {
      expect(injected.sessionFrames).toBe(bus);
    } finally {
      injected.dispose();
    }
  });

  it("accepts image input and forwards it to the model", async () => {
    await host.runtime.createConversation("coding-images");
    const image = { name: "capture.png", dataUrl: samplePngDataUrl() };

    const { turnId } = await host.runtime.send(
      "coding-images",
      { text: "看这张图", images: [image] },
      ACCESS_TOKEN,
    );
    await host.runtime.waitForTurn("coding-images", turnId);

    const snapshot = await host.runtime.getSnapshot("coding-images");
    expect(snapshot.messages[0]?.images).toEqual([image]);
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(image.dataUrl);
  });

  it("accepts an image-only message", async () => {
    await host.runtime.createConversation("coding-image-only");
    const dataUrl = samplePngDataUrl();

    const { turnId } = await host.runtime.send(
      "coding-image-only",
      { text: "", images: [{ name: "capture.png", dataUrl }] },
      ACCESS_TOKEN,
    );
    await host.runtime.waitForTurn("coding-image-only", turnId);

    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(dataUrl);
  });

  it("keeps image attachments in later transcript context", async () => {
    await host.runtime.createConversation("coding-image-history");
    const dataUrl = samplePngDataUrl();
    const first = await host.runtime.send(
      "coding-image-history",
      { text: "看这张图", images: [{ name: "capture.png", dataUrl }] },
      ACCESS_TOKEN,
    );
    await host.runtime.waitForTurn("coding-image-history", first.turnId);
    const second = await host.runtime.send(
      "coding-image-history",
      { text: "继续", images: [] },
      ACCESS_TOKEN,
    );
    await host.runtime.waitForTurn("coding-image-history", second.turnId);

    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(dataUrl);
  });

  it("normalizes oversized images before they are stored", async () => {
    await host.runtime.createConversation("coding-image-normalize");
    const dataUrl = toDataUrl("image/png", pngBytes({ width: 2_500, height: 10 }));

    const { turnId } = await host.runtime.send(
      "coding-image-normalize",
      { text: "看长图", images: [{ name: "long.png", dataUrl }] },
      ACCESS_TOKEN,
    );
    await host.runtime.waitForTurn("coding-image-normalize", turnId);

    const snapshot = await host.runtime.getSnapshot("coding-image-normalize");
    const stored = snapshot.messages[0]?.images[0];
    expect(stored?.dataUrl).not.toBe(dataUrl);
    const bytes = Buffer.from(stored?.dataUrl.split(",")[1] ?? "", "base64");
    expect(probeImage(bytes)?.width).toBe(2_000);
  });

  it("inserts a steer into the active turn before the next step", async () => {
    respond = (call) =>
      call === 1
        ? toolCallBody("Read", { file_path: "D:/coding-workspace/missing.txt" })
        : streamBody("continued");
    await host.runtime.createConversation("coding-turn-steer");

    const first = await host.runtime.enqueue(
      "coding-turn-steer",
      { text: "first", images: [] },
      ACCESS_TOKEN,
    );
    if (first.status !== "started") throw new Error("first message did not start");
    const second = await host.runtime.enqueue(
      "coding-turn-steer",
      { text: "second requirement", images: [] },
      ACCESS_TOKEN,
    );
    expect(second).toEqual({
      status: "steered",
      turnId: first.turnId,
      messageId: expect.any(String),
      position: 0,
    });

    await host.runtime.waitForTurn("coding-turn-steer", first.turnId);

    // 同一个 Turn 内继续下一步，并把插入的消息带进模型请求。
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain("second requirement");
    expect(
      frames.some(
        (frame) =>
          frame.event.type === "session-item" &&
          frame.event.item.payload.kind === "user" &&
          frame.event.item.payload.text === "second requirement" &&
          frame.turnId === first.turnId,
      ),
    ).toBe(true);
    const final = await host.runtime.getSnapshot("coding-turn-steer");
    expect(final.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(
      final.messages.filter((message) => message.role === "user").map((message) => message.text),
    ).toEqual(["first", "second requirement"]);
  });

  it("keeps the turn open when a steer arrives during the final step", async () => {
    let release!: () => void;
    responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    respond = (call) => streamBody(call === 1 ? "first answer" : "second answer");
    await host.runtime.createConversation("coding-turn-steer-final");

    const first = await host.runtime.enqueue(
      "coding-turn-steer-final",
      { text: "first", images: [] },
      ACCESS_TOKEN,
    );
    if (first.status !== "started") throw new Error("first message did not start");
    await expect.poll(() => requests.length, { timeout: 5_000, interval: 10 }).toBe(1);

    // 模型已经流式生成最终回答时插入：这条消息必须留在当前 Turn，而不是变成新 Turn。
    const second = await host.runtime.enqueue(
      "coding-turn-steer-final",
      { text: "stay in this turn", images: [] },
      ACCESS_TOKEN,
    );
    expect(second).toEqual({
      status: "steered",
      turnId: first.turnId,
      messageId: expect.any(String),
      position: 0,
    });

    release();
    await host.runtime.waitForTurn("coding-turn-steer-final", first.turnId);

    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain("stay in this turn");
    const final = await host.runtime.getSnapshot("coding-turn-steer-final");
    expect(final.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(final.activeTurnId).toBeUndefined();
  });

  it("drops an undelivered steer when the active coding run is cancelled", async () => {
    holdResponse = true;
    await host.runtime.createConversation("coding-cancel");
    const { turnId, snapshot } = await host.runtime.send(
      "coding-cancel",
      { text: "运行一个长任务", images: [] },
      ACCESS_TOKEN,
    );
    const messageId = snapshot.activeMessageId;
    expect(messageId).toBeDefined();
    const steered = await host.runtime.enqueue(
      "coding-cancel",
      { text: "待插入任务", images: [] },
      ACCESS_TOKEN,
    );
    expect(steered).toMatchObject({ status: "steered", turnId });

    host.runtime.cancel("coding-cancel", turnId);

    await expect
      .poll(
        () =>
          frames.some(
            (frame) =>
              frame.turnId === turnId &&
              frame.event.type === "session-item" &&
              frame.event.item.payload.kind === "turn-end" &&
              frame.event.item.status === "interrupted",
          ),
        { timeout: 5_000, interval: 10 },
      )
      .toBe(true);
    await host.runtime.waitForTurn("coding-cancel", turnId);

    const final = await host.runtime.getSnapshot("coding-cancel");
    expect(final.messages.map((message) => [message.role, message.status])).toEqual([
      ["user", "complete"],
      ["assistant", "interrupted"],
    ]);
    expect(final.messages.some((message) => message.text.includes("待插入任务"))).toBe(false);
  });

  it("drops a pending steer when the host shuts down", async () => {
    holdResponse = true;
    await host.runtime.createConversation("coding-shutdown");
    const first = await host.runtime.enqueue(
      "coding-shutdown",
      { text: "first", images: [] },
      ACCESS_TOKEN,
    );
    expect(first.status).toBe("started");
    await expect.poll(() => requests.length, { timeout: 5_000, interval: 10 }).toBe(1);
    const second = await host.runtime.enqueue(
      "coding-shutdown",
      { text: "second", images: [] },
      ACCESS_TOKEN,
    );
    expect(second).toMatchObject({ status: "steered" });

    await host.shutdown();

    expect(requests).toHaveLength(1);
    expect(
      frames.some(
        (frame) =>
          frame.event.type === "session-item" &&
          frame.event.item.payload.kind === "user" &&
          frame.event.item.payload.text === "second",
      ),
    ).toBe(false);
  });

  it("deletes durable rows before releasing the conversation runtime", async () => {
    const order: string[] = [];
    const catalog = {
      list: async () => ({ items: [] }),
      getSession: async () => undefined,
      delete: async () => {
        order.push("delete");
      },
    };
    const local = startCodingHost({ catalog });
    const release = vi.spyOn(local.runtime, "releaseConversation").mockImplementation(async () => {
      order.push("release");
    });
    try {
      await local.deleteConversation("coding-delete");
      expect(order).toEqual(["delete", "release"]);
      expect(release).toHaveBeenCalledWith("coding-delete");
    } finally {
      local.dispose();
    }
  });

  it("refuses to delete when the host has no session catalog", async () => {
    await expect(host.deleteConversation("coding-delete")).rejects.toThrow("会话历史不可用");
  });
});

function codingSeed() {
  return {
    activeAgentId: CODING_AGENT_ID,
    participantAgentIds: [CODING_AGENT_ID],
    bots: [{ id: CODING_AGENT_ID, name: "Coding 助手", role: "engineer" }],
  };
}

function fakeRuntime(): AgentRuntime {
  return {
    cancel: vi.fn(),
    dispose: vi.fn(),
    chatContextWindow: () => undefined,
    chatEndpoint: () => ({ baseUrl: "http://127.0.0.1:1/v1", model: "test" }),
    configureModelRoutes: vi.fn(),
    generateText: vi.fn(async () => "summary"),
    modelTokenProvider: () => async () => "token",
  } as unknown as AgentRuntime;
}

function makeBot(): CodingBot {
  const executor: AgentExecutor<CodingAgentInput> = {
    prepare: async () => ({ system: "", messages: [] }),
  };
  return {
    id: CODING_AGENT_ID,
    identity: {
      name: "Coding 助手",
      role: "engineer",
      responsibility: "测试 coding 会话。",
      owns: ["coding"],
    },
    discovery: { visibleTo: { kind: "bots", agentIds: [] } },
    domain: "coding",
    executor,
    policy: CODING_POLICY,
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function makeApp({
  store,
  items,
  runner,
  sessionFrames,
}: {
  store: MemoryConversationStore;
  items: SessionItemStore;
  runner: StepRunner;
  sessionFrames?: SessionFrameBus;
}): CodingApplication {
  return new CodingApplication({
    agentRuntime: fakeRuntime(),
    store,
    bot: makeBot(),
    sessionItems: items,
    stepRunner: runner,
    ...(sessionFrames === undefined ? {} : { sessionFrames }),
    onSnapshot: () => undefined,
  });
}

describe("CodingApplication steer and recovery", () => {
  it("inserts a steer into the active turn without starting another turn", async () => {
    const store = new MemoryConversationStore();
    const items = new MemorySessionItemStore();
    const gate = deferred();
    const stepIndexes: number[] = [];
    const runner: StepRunner = {
      async run(step) {
        stepIndexes.push(step.index);
        // 第一步先挂起，让第二条消息在 step 边界前插入。
        if (step.index === 0) await gate.promise;
        return step.index === 0
          ? { outcome: "completed", finishReason: "tool-calls" }
          : { outcome: "completed", finishReason: "stop" };
      },
    };
    const app = makeApp({ store, items, runner });
    await app.createConversation("coding-steer");

    const first = await app.enqueue("coding-steer", { text: "first", images: [] }, "token");
    if (first.status !== "started") throw new Error("first message did not start");
    const second = await app.enqueue("coding-steer", { text: "second", images: [] }, "token");
    expect(second).toEqual({
      status: "steered",
      turnId: first.turnId,
      messageId: expect.any(String),
      position: 0,
    });

    gate.resolve();
    await app.waitForTurn("coding-steer", first.turnId);

    // 同一个 Turn 内继续第二步，没有创建第二个 Turn。
    expect(stepIndexes).toEqual([0, 1]);
    const snapshot = await app.getSnapshot("coding-steer");
    expect(
      snapshot.messages.filter((message) => message.role === "user").map((message) => message.text),
    ).toEqual(["first", "second"]);
  });

  it("records the manual compaction lifecycle in the context state", async () => {
    const store = new MemoryConversationStore();
    const items = new MemorySessionItemStore();
    const frames = new SessionFrameBus();
    const durable: SessionFrame[] = [];
    frames.subscribe({ onFrame: (frame) => durable.push(frame) });
    const runner: StepRunner = {
      async run() {
        return { outcome: "completed", finishReason: "stop" };
      },
    };
    const app = makeApp({ store, items, runner, sessionFrames: frames });
    await app.createConversation("coding-compact");
    const { turnId } = await app.send("coding-compact", { text: "旧问题", images: [] }, "token");
    await app.waitForTurn("coding-compact", turnId);

    const { result, snapshot } = await app.compactConversation("coding-compact", "token");
    expect(result.status).toBe("compacted");

    const state = await store.loadContextState("coding-compact");
    expect(state?.compaction).toMatchObject({
      state: "succeeded",
      trigger: "manual",
    });
    // 摘要边界是 transcript 条目，不再写旧的旁路检查点。
    expect(
      await createContextTranscript({ items }).latestCompaction("coding-compact"),
    ).toMatchObject({ trigger: "manual", summary: expect.any(String) });
    // 宿主（TUI）只读快照：边界必须随快照下发，否则界面上没有压缩行。
    expect(snapshot.contextCompactionBoundaries).toHaveLength(1);
    expect(snapshot.contextCompactionBoundaries?.[0]).toMatchObject({
      summary: expect.any(String),
      throughMessageId: expect.any(String),
    });

    // 压缩条目与普通条目共用条目漏斗：写条目、发布 durable 帧、推进快照 lastSeq。
    // 三者缺一都会让宿主游标落后于真实条目，进而被「过期快照」守卫静默丢弃。
    const [compactionItem] = await items.readItemsOfKind("coding-compact", "compaction");
    if (compactionItem === undefined) throw new Error("压缩条目未写入");
    expect(snapshot.lastSeq).toBeGreaterThanOrEqual(compactionItem.seq);

    const compactionFrame = durable.find(
      (frame) => frame.event.item.itemId === compactionItem.itemId,
    );
    expect(compactionFrame).toMatchObject({
      sessionId: "coding-compact",
      seq: compactionItem.seq,
      event: { type: "session-item", item: { payload: { kind: "compaction" } } },
    });
  });

  it("drops an undelivered steer when the active run is cancelled", async () => {
    const store = new MemoryConversationStore();
    const items = new MemorySessionItemStore();
    const runner: StepRunner = {
      run: (_step, _context, signal) =>
        new Promise((resolve) => {
          if (signal.aborted) {
            resolve({ outcome: "aborted" });
            return;
          }
          signal.addEventListener("abort", () => resolve({ outcome: "aborted" }), { once: true });
        }),
    };
    const app = makeApp({ store, items, runner });
    await app.createConversation("coding-stop");

    const first = await app.enqueue("coding-stop", { text: "first", images: [] }, "token");
    if (first.status !== "started") throw new Error("first message did not start");
    const second = await app.enqueue("coding-stop", { text: "second", images: [] }, "token");
    expect(second).toMatchObject({ status: "steered", turnId: first.turnId });

    app.cancel("coding-stop", first.turnId);
    await app.waitForTurn("coding-stop", first.turnId);

    const snapshot = await app.getSnapshot("coding-stop");
    expect(snapshot.messages.map((message) => [message.role, message.status])).toEqual([
      ["user", "complete"],
      ["assistant", "interrupted"],
    ]);
    expect(
      snapshot.messages.filter((message) => message.role === "user").map((message) => message.text),
    ).toEqual(["first"]);
  });

  it("aborts the active run and drops undelivered steers when a conversation is released", async () => {
    const store = new MemoryConversationStore();
    const items = new MemorySessionItemStore();
    const runner: StepRunner = {
      run: (_step, _context, signal) =>
        new Promise((resolve) => {
          if (signal.aborted) {
            resolve({ outcome: "aborted" });
            return;
          }
          signal.addEventListener("abort", () => resolve({ outcome: "aborted" }), { once: true });
        }),
    };
    const app = makeApp({ store, items, runner });
    await app.createConversation("coding-release");

    const first = await app.enqueue("coding-release", { text: "长任务", images: [] }, "token");
    if (first.status !== "started") throw new Error("first message did not start");
    const second = await app.enqueue("coding-release", { text: "待插入", images: [] }, "token");
    expect(second).toMatchObject({ status: "steered", turnId: first.turnId });

    await app.releaseConversation("coding-release");

    const snapshot = await app.getSnapshot("coding-release");
    expect(snapshot.activeTurnId).toBeUndefined();
    expect(snapshot.messages.map((message) => [message.role, message.status])).toEqual([
      ["user", "complete"],
      ["assistant", "interrupted"],
    ]);
    expect(snapshot.messages.some((message) => message.text.includes("待插入"))).toBe(false);
  });

  it("closes the interrupted message on startup recovery and accepts the next turn", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "answra-coding-recovery-"));
    const conversationId = "coding-recovery";
    const id = sessionId(conversationId);
    try {
      const previous = new SqliteConversationStore(root);
      await previous.create(conversationId, codingSeed(), { scope: "coding" });
      await previous.items.appendItems(id, [
        {
          itemId: "user-1",
          status: "complete",
          createdAt: "2026-11-23T10:00:00.000Z",
          turnId: "turn-1",
          payload: { kind: "user", text: "旧问题", images: [] },
        },
      ]);
      await previous.items.beginTurn(id, "turn-1");
      await previous.items.appendItems(id, [
        {
          itemId: "assistant-1:text",
          status: "interrupted",
          createdAt: "2026-11-23T10:00:01.000Z",
          turnId: "turn-1",
          messageId: "assistant-1",
          authorAgentId: CODING_AGENT_ID,
          payload: { kind: "text", text: "半截回复" },
        },
      ]);
      await previous.close();

      const store = new SqliteConversationStore(root);
      try {
        const runner: StepRunner = {
          async run() {
            return { outcome: "completed", finishReason: "stop" };
          },
        };
        const app = makeApp({ store, items: store.items, runner });

        const recovered = await app.getSnapshot(conversationId);
        expect(recovered.activeMessageId).toBeUndefined();
        expect(recovered.messages.map((item) => [item.role, item.status])).toEqual([
          ["user", "complete"],
          ["assistant", "interrupted"],
        ]);

        const next = await app.send(conversationId, { text: "继续", images: [] }, "token");
        await app.waitForTurn(conversationId, next.turnId);
        const final = await app.getSnapshot(conversationId);
        expect(final.messages.map((item) => [item.role, item.status])).toEqual([
          ["user", "complete"],
          ["assistant", "interrupted"],
          ["user", "complete"],
          ["assistant", "complete"],
        ]);
      } finally {
        await store.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("resumes a queued turn from a previous process only when a token is supplied", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "answra-coding-queued-"));
    const conversationId = "coding-queued-recovery";
    const id = sessionId(conversationId);
    try {
      const previous = new SqliteConversationStore(root);
      await previous.create(conversationId, codingSeed(), { scope: "coding" });
      await previous.items.appendItems(id, [
        {
          itemId: "user-1",
          status: "complete",
          createdAt: "2026-11-23T10:00:00.000Z",
          turnId: "turn-1",
          payload: { kind: "user", text: "排队问题", images: [] },
        },
      ]);
      await previous.close();

      const store = new SqliteConversationStore(root);
      try {
        const runner: StepRunner = {
          async run() {
            return { outcome: "completed", finishReason: "stop" };
          },
        };
        const app = makeApp({ store, items: store.items, runner });

        // 没有令牌就恢复会把排队消息烧成一条失败回复，因此必须先拒绝。
        await expect(app.getSnapshot(conversationId)).rejects.toThrow(
          "排队消息需要访问令牌才能继续",
        );

        await app.getSnapshot(conversationId, "token");
        await app.waitForQueue(conversationId, "turn-1");
        const snapshot = await app.getSnapshot(conversationId);
        expect(snapshot.messages.map((item) => [item.role, item.status])).toEqual([
          ["user", "complete"],
          ["assistant", "complete"],
        ]);
        expect(snapshot.activeMessageId).toBeUndefined();
      } finally {
        await store.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
