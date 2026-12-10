import type {
  ConversationModelConfig,
  ConversationSessionSummary,
  ConversationSnapshot,
} from "@answra/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingSession } from "../../src/session/codingSession";
import type { TuiSessionPresence } from "../../src/tui/app/sessionPresence";
import { TuiViewStore } from "../../src/tui/app/viewStore";
import { TuiRunController } from "../../src/tui/runController";

const model: ConversationModelConfig = {
  chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "test-model", auth: "local" },
  answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "test-model", auth: "local" },
};

const otherModel: ConversationModelConfig = {
  chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "other-model", auth: "local" },
  answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "other-model", auth: "local" },
};

function snapshot(conversationId: string, lastSeq = 0): ConversationSnapshot {
  return { conversationId, lastSeq, messages: [] };
}

function summary(conversationId: string, messageCount = 1): ConversationSessionSummary {
  return {
    conversationId,
    scope: "coding",
    title: conversationId,
    messageCount,
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
  };
}

function presenceOf(
  conversationId: string,
  overrides: Partial<TuiSessionPresence> = {},
): TuiSessionPresence {
  return { conversationId, status: "idle", queued: 0, attention: false, ...overrides };
}

function createSession(conversationId: string, sessionModel: ConversationModelConfig = model) {
  let currentId = conversationId;
  let currentModel = sessionModel;
  let busy = false;
  const sent: string[] = [];
  const waits: Array<() => void> = [];
  const start = (text: string): string => {
    sent.push(text);
    busy = true;
    return `run-${sent.length}`;
  };
  const session = {
    get currentConversationId() {
      return currentId;
    },
    get modelConfig() {
      return currentModel;
    },
    get busy() {
      return busy;
    },
    canRelease: true,
    open: vi.fn(async () => snapshot(currentId)),
    refresh: vi.fn(async () => snapshot(currentId)),
    send: vi.fn(async (text: string) => start(text)),
    enqueue: vi.fn(async (text: string) => {
      const turnId = start(text);
      return {
        queueId: `queue-${turnId}`,
        status: "started" as const,
        position: 0 as const,
        turnId,
        snapshot: snapshot(currentId),
      };
    }),
    waitForQueueStart: vi.fn(),
    wait: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          waits.push(() => {
            busy = false;
            resolve();
          });
        }),
    ),
    cancel: vi.fn(() => true),
    cancelTurn: vi.fn(() => {
      busy = false;
    }),
    clear: vi.fn(async () => snapshot(currentId)),
    compact: vi.fn(async () => ({
      result: { status: "compacted" as const },
      snapshot: snapshot(currentId),
    })),
    startNewConversation: vi.fn(async () => {
      currentId = `${conversationId}-next`;
      return snapshot(currentId);
    }),
    deleteSession: vi.fn(async () => undefined),
    deleteConversation: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    findSession: vi.fn(async (id: string) => summary(id)),
    setModel: vi.fn((next: ConversationModelConfig) => {
      currentModel = next;
    }),
    setAccessToken: vi.fn(),
    close: vi.fn(),
  } as unknown as CodingSession;
  return { session, sent, waits };
}

function createController(
  session: CodingSession,
  store: TuiViewStore,
  factory?: (model: ConversationModelConfig, token?: string, id?: string) => CodingSession,
  options: { maxResidentSessions?: number } = {},
): TuiRunController {
  const controller = new TuiRunController({
    store,
    ...(factory === undefined ? {} : { createSession: factory }),
    resolveAccessToken: async () => "token",
    ...(options.maxResidentSessions === undefined
      ? {}
      : { maxResidentSessions: options.maxResidentSessions }),
  });
  controller.register(session);
  return controller;
}

/** 每次创建都记录实例与模型，便于断言回收后重开用的是哪份配置。 */
function createTrackingFactory(
  created: Array<ReturnType<typeof createSession>>,
  models: ConversationModelConfig[] = [],
): (config: ConversationModelConfig, token?: string, id?: string) => CodingSession {
  let generated = 0;
  return (config, _token, id) => {
    models.push(config);
    generated += 1;
    const next = createSession(id ?? `generated-${generated}`, config);
    created.push(next);
    return next.session;
  };
}

describe("TuiRunController", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("switches back to a running session with its latest snapshot", async () => {
    const store = new TuiViewStore();
    const background = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(
      background.session,
      store,
      (_model, _token, id) => createSession(id ?? "generated").session,
    );

    controller.submit("first");
    await Promise.resolve();
    await controller.activate("conversation-2");
    expect(store.getSnapshot()).toMatchObject({ phase: "idle" });

    vi.mocked(background.session.refresh).mockResolvedValue({
      ...snapshot("conversation-1", 7),
      activeTurnId: "run-1",
      messages: [
        { id: "message-1", role: "assistant", text: "background", images: [], status: "streaming" },
      ],
    });
    await controller.activate("conversation-1");

    expect(background.session.refresh).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toMatchObject({
      view: { messages: [expect.objectContaining({ id: "message-1" })] },
      phase: "running",
    });
  });

  it("does not let a background completion change the foreground phase", async () => {
    const store = new TuiViewStore();
    const background = createSession("conversation-1");
    const foreground = createSession("conversation-2");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(background.session, store, () => foreground.session);

    controller.submit("background");
    await Promise.resolve();
    await controller.activate("conversation-2");
    background.waits.shift()?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(store.getSnapshot()).toMatchObject({ phase: "idle", localError: undefined });
  });

  it("cancels only the active session", async () => {
    const store = new TuiViewStore();
    const background = createSession("conversation-1");
    const foreground = createSession("conversation-2");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(background.session, store, () => foreground.session);

    controller.submit("background");
    await Promise.resolve();
    await controller.activate("conversation-2");
    controller.submit("foreground");
    await Promise.resolve();

    expect(controller.cancel()).toBe(true);
    expect(foreground.session.cancelTurn).toHaveBeenCalledTimes(1);
    expect(background.session.cancelTurn).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toMatchObject({ phase: "cancelling", queued: 0 });
  });

  it("creates an independent session and keeps the previous runtime", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(active.session, store, () => {
      const next = createSession(`generated-${created.length + 1}`);
      created.push(next);
      return next.session;
    });

    await controller.createNew();

    expect(active.session.startNewConversation).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toMatchObject({ phase: "idle", view: { lastSeq: 0 } });
    expect(controller.activeSession?.currentConversationId).toBe("generated-1");

    controller.submit("next");
    await Promise.resolve();
    expect(created[0]?.sent).toEqual(["next"]);
    expect(active.sent).toEqual([]);

    // 旧 runtime 仍在：切回旧会话只需 refresh，不重新创建。
    await controller.activate("conversation-1");
    expect(active.session.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a running session alive when creating another one", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(
      active.session,
      store,
      () => createSession("generated-1").session,
    );

    controller.submit("background");
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("running"));

    await controller.createNew();
    expect(store.getSnapshot().phase).toBe("idle");

    await controller.activate("conversation-1");
    expect(store.getSnapshot().phase).toBe("running");

    active.waits.shift()?.();
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("idle"));
  });

  it("publishes run facts for foreground and background sessions", async () => {
    const store = new TuiViewStore();
    const background = createSession("conversation-1");
    const foreground = createSession("generated-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(background.session, store, () => foreground.session);

    controller.submit("background");
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("running"));
    await controller.createNew();

    const sessions = new Map(
      store.getSnapshot().sessions.map((session) => [session.conversationId, session]),
    );
    expect(sessions.get("conversation-1")).toMatchObject({ status: "running", queued: 0 });
    expect(sessions.get("generated-1")).toMatchObject({ status: "idle", queued: 0 });
    expect(controller.sessions()).toHaveLength(2);

    background.waits.shift()?.();
    await vi.waitFor(() =>
      expect(
        store.getSnapshot().sessions.find((item) => item.conversationId === "conversation-1"),
      ).toMatchObject({ status: "idle" }),
    );
    // 后台完成只更新运行事实，不抢活动会话的 phase。
    expect(store.getSnapshot().phase).toBe("idle");
  });

  it("closes every registered session when the target is released", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created = createSession("generated-1");
    const controller = createController(active.session, store, () => created.session);

    await controller.createNew();
    controller.closeAll();

    expect(active.session.close).toHaveBeenCalledTimes(1);
    expect(created.session.close).toHaveBeenCalledTimes(1);
    expect(controller.sessions()).toEqual([]);
    expect(controller.activeSession).toBeUndefined();
  });

  it("publishes a start time only while the session keeps running", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);

    controller.submit("hi");
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("running"));
    expect(store.getSnapshot().sessions[0]?.startedAt).toEqual(expect.any(Number));

    active.waits.shift()?.();
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("idle"));
    expect(store.getSnapshot().sessions[0]?.startedAt).toBeUndefined();
  });

  it("cancels a background session without changing the foreground phase", async () => {
    const store = new TuiViewStore();
    const background = createSession("conversation-1");
    const foreground = createSession("generated-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(background.session, store, () => foreground.session);

    controller.submit("background");
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("running"));
    await controller.createNew();

    expect(controller.cancelSession("conversation-1")).toBe(true);
    expect(background.session.cancelTurn).toHaveBeenCalledWith("run-1");
    expect(store.getSnapshot().phase).toBe("idle");
  });

  it("deletes a background session while the foreground keeps running", async () => {
    const store = new TuiViewStore();
    const background = createSession("conversation-1");
    const foreground = createSession("generated-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(background.session, store, () => foreground.session);

    await controller.createNew();
    controller.submit("foreground");
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("running"));

    await controller.delete("conversation-1");

    expect(foreground.session.deleteConversation).toHaveBeenCalledWith("conversation-1");
    expect(background.session.close).toHaveBeenCalledTimes(1);
    expect(controller.sessions().map((session) => session.conversationId)).toEqual(["generated-1"]);
    expect(store.getSnapshot().phase).toBe("running");
  });

  it("refuses to delete the current session while compaction is running", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);
    store.beginCompaction();

    await expect(controller.delete("conversation-1")).rejects.toThrow("正在压缩上下文");
    expect(active.session.deleteSession).not.toHaveBeenCalled();
  });

  it("deletes a background session while the current one compacts", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);
    store.beginCompaction();

    await controller.delete("conversation-9");

    expect(active.session.deleteConversation).toHaveBeenCalledWith("conversation-9");
  });

  it("requires a session factory to create a new conversation", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);

    await expect(controller.createNew()).rejects.toThrow("会话创建器");
    expect(controller.activeSession?.currentConversationId).toBe("conversation-1");
  });

  it("keeps a prompt visible while the host accepts it", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);
    let accept!: (turnId: string) => void;
    vi.mocked(active.session.enqueue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = (turnId) =>
            resolve({
              queueId: `queue-${turnId}`,
              status: "started",
              position: 0,
              turnId,
              snapshot: snapshot("conversation-1"),
            });
        }),
    );

    controller.submit("first");
    await Promise.resolve();
    expect(store.getSnapshot().queuedPrompts).toMatchObject([
      { text: "first", imageCount: 0, status: "sending" },
    ]);

    accept("run-1");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().queuedPrompts).toEqual([]);

    active.waits.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
  });

  it("keeps a steered prompt visible until the message reaches the transcript", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);

    controller.submit("first");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({ phase: "running" });

    vi.mocked(active.session.enqueue).mockResolvedValueOnce({
      status: "steered",
      turnId: "run-1",
      messageId: "steer-message-1",
      position: 0,
    });
    controller.submit("inserted");
    await vi.waitFor(() =>
      expect(store.getSnapshot().queuedPrompts).toMatchObject([
        { text: "inserted", imageCount: 0, status: "steered" },
      ]),
    );

    expect(store.getSnapshot().phase).toBe("running");
    expect(active.waits).toHaveLength(1);
    // 正文本身就是持续投影，不再叠加瞬时通知。
    expect(store.getSnapshot().notifications.current).toBeNull();

    store.applySnapshot({
      conversationId: "conversation-1",
      lastSeq: 1,
      messages: [
        {
          id: "steer-message-1",
          role: "user",
          text: "inserted",
          images: [],
          status: "complete",
        },
      ],
    });
    await vi.waitFor(() => expect(store.getSnapshot().queuedPrompts).toEqual([]));

    active.waits.shift()?.();
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("idle"));
  });

  it("cancels a steered turn even when no local run is waiting", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize({
      conversationId: "conversation-1",
      lastSeq: 0,
      messages: [],
      activeTurnId: "run-remote",
    });
    const controller = createController(active.session, store);
    vi.mocked(active.session.enqueue).mockResolvedValueOnce({
      status: "steered",
      turnId: "run-remote",
      messageId: "steer-message-1",
      position: 0,
    });

    controller.submit("inserted");
    await vi.waitFor(() =>
      expect(store.getSnapshot().queuedPrompts).toMatchObject([
        { text: "inserted", status: "steered" },
      ]),
    );

    expect(controller.cancel()).toBe(true);
    expect(active.session.cancelTurn).toHaveBeenCalledWith("run-remote");
    await vi.waitFor(() => expect(store.getSnapshot().queuedPrompts).toEqual([]));
  });

  it("drops an unidentified steered prompt when the turn goes idle", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);

    controller.submit("first");
    await Promise.resolve();
    await Promise.resolve();

    // 旧版远端 host 不返回 messageId：无法按消息 id 对账。
    vi.mocked(active.session.enqueue).mockResolvedValueOnce({
      status: "steered",
      turnId: "run-1",
      position: 0,
    });
    controller.submit("inserted");
    await vi.waitFor(() =>
      expect(store.getSnapshot().queuedPrompts).toMatchObject([
        { text: "inserted", status: "steered" },
      ]),
    );

    active.waits.shift()?.();
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("idle"));
    await vi.waitFor(() => expect(store.getSnapshot().queuedPrompts).toEqual([]));
  });

  it("does not drop a prompt queued after cancellation clears an in-flight send", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);
    let accept!: (turnId: string) => void;
    vi.mocked(active.session.enqueue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = (turnId) =>
            resolve({
              queueId: `queue-${turnId}`,
              status: "started",
              position: 0,
              turnId,
              snapshot: snapshot("conversation-1"),
            });
        }),
    );

    controller.submit("first");
    await Promise.resolve();
    controller.cancel();
    controller.submit("second");
    expect(store.getSnapshot().queuedPrompts).toMatchObject([{ text: "second", status: "queued" }]);

    accept("run-1");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(active.sent).toEqual(["second"]);
    expect(store.getSnapshot().queuedPrompts).toEqual([]);

    active.waits.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().phase).toBe("idle");
  });

  it("keeps a host-queued prompt until the host starts it", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store);
    vi.mocked(active.session.enqueue).mockResolvedValueOnce({
      queueId: "queue-1",
      status: "queued",
      position: 1,
    });
    let start!: (turnId: string) => void;
    vi.mocked(active.session.waitForQueueStart).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          start = (turnId) =>
            resolve({ queueId: "queue-1", turnId, snapshot: snapshot("conversation-1") });
        }),
    );

    controller.submit("queued");
    await Promise.resolve();
    expect(store.getSnapshot().queuedPrompts).toMatchObject([
      { text: "queued", imageCount: 0, status: "queued" },
    ]);

    start("run-1");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().queuedPrompts).toEqual([]);
    expect(active.waits).toHaveLength(1);

    active.waits.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().phase).toBe("idle");
  });

  it("cancels a turn that only exists in the snapshot", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    store.initialize({ ...snapshot("conversation-1", 3), activeTurnId: "promoted-turn" });
    const controller = createController(active.session, store);

    // 异常收口后提升的 Turn 没有本地 run，activeTurnId 是唯一运行事实。
    expect(controller.runtime()).toMatchObject({ runActive: true, activeRunActive: true });
    expect(controller.cancel()).toBe(true);
    expect(active.session.cancelTurn).toHaveBeenCalledWith("promoted-turn");
  });

  it("reports the active conversation on register, switch, new and delete", async () => {
    const store = new TuiViewStore();
    const changes: string[] = [];
    const active = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    let generated = 0;
    const controller = new TuiRunController({
      store,
      createSession: (_model, _token, id) => {
        if (id !== undefined) return createSession(id).session;
        generated += 1;
        return createSession(`generated-${generated}`).session;
      },
      resolveAccessToken: async () => "token",
      onConversationChange: (conversationId) => changes.push(conversationId),
    });
    controller.register(active.session);

    await controller.activate("conversation-2");
    await controller.createNew();
    await controller.activate("conversation-1");

    expect(changes).toEqual(["conversation-1", "conversation-2", "generated-1", "conversation-1"]);
  });

  it("refuses to delete a busy target and leaves idle runtimes closable", async () => {
    const store = new TuiViewStore();
    const active = createSession("conversation-1");
    const target = createSession("conversation-2");
    store.initialize(snapshot("conversation-1"));
    const controller = createController(active.session, store, () => target.session);

    await controller.activate("conversation-2");
    controller.submit("busy");
    await Promise.resolve();

    await expect(controller.delete("conversation-2")).rejects.toThrow("正在运行");
    target.waits.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    await controller.activate("conversation-1");
    await controller.delete("conversation-2");
    expect(target.session.close).toHaveBeenCalledTimes(1);
    // 删除非活动会话后，presence 不能继续保留已关闭的 runtime。
    expect(store.getSnapshot().sessions.map((session) => session.conversationId)).not.toContain(
      "conversation-2",
    );
  });

  it("reclaims the least recently used idle session when opening another", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(first.session, store, createTrackingFactory(created), {
      maxResidentSessions: 3,
    });

    await controller.createNew();
    await controller.createNew();
    await controller.createNew();

    expect(first.session.release).toHaveBeenCalledTimes(1);
    expect(first.session.close).toHaveBeenCalledTimes(1);
    expect(created[1]?.session.release).not.toHaveBeenCalled();
    expect(controller.sessions().map((item) => item.conversationId)).toEqual([
      "generated-1",
      "generated-2",
      "generated-3",
    ]);
  });

  it("keeps a running background session and reclaims an older idle one", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(first.session, store, createTrackingFactory(created), {
      maxResidentSessions: 3,
    });

    await controller.createNew();
    controller.submit("background");
    await controller.createNew();
    await controller.createNew();

    expect(first.session.release).toHaveBeenCalledTimes(1);
    expect(created[0]?.session.release).not.toHaveBeenCalled();

    created[0]?.waits.shift()?.();
    await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("idle"));
  });

  it("does not reclaim a session without a persisted history row", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(first.session, store, createTrackingFactory(created), {
      maxResidentSessions: 2,
    });
    await controller.createNew();
    const active = created[0];
    if (active === undefined) throw new Error("factory must create one session");
    vi.mocked(active.session.findSession).mockImplementation(async (id) =>
      id === "conversation-1" ? summary(id, 0) : summary(id),
    );

    await controller.createNew();

    // 空会话回收后既不在 live 列表也不在历史里，等于凭空消失：宁可软超限。
    expect(first.session.release).not.toHaveBeenCalled();
    expect(controller.sessions()).toHaveLength(3);
  });

  it("does not reclaim an unread background completion", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(first.session, store, createTrackingFactory(created), {
      maxResidentSessions: 2,
    });
    await controller.createNew();
    vi.spyOn(store, "sessionPresence").mockImplementation((conversationId) =>
      presenceOf(conversationId, conversationId === "conversation-1" ? { attention: true } : {}),
    );

    await controller.createNew();

    expect(first.session.release).not.toHaveBeenCalled();
    expect(controller.sessions()).toHaveLength(3);
  });

  it("keeps a session resident when the host refuses to release it", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(first.session, store, createTrackingFactory(created), {
      maxResidentSessions: 2,
    });
    await controller.createNew();
    vi.mocked(first.session.release).mockRejectedValueOnce(new Error("turn still open"));

    await controller.createNew();

    // 释放失败不进入半关闭状态：不 close、不移除，下一次打开时重新评估容量。
    expect(first.session.close).not.toHaveBeenCalled();
    expect(controller.sessions()).toHaveLength(3);
  });

  it("reopens a reclaimed session with its remembered model", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const models: ConversationModelConfig[] = [];
    const controller = createController(
      first.session,
      store,
      createTrackingFactory(created, models),
      { maxResidentSessions: 2 },
    );

    await controller.createNew();
    created[0]?.session.setModel(otherModel);
    await controller.activate("conversation-1");
    await controller.createNew();
    expect(created[0]?.session.release).toHaveBeenCalledTimes(1);

    await controller.activate("generated-1");

    expect(models.at(-1)).toBe(otherModel);
    expect(controller.activeSession?.modelConfig).toBe(otherModel);
  });

  it("never reclaims when no resident limit is configured", async () => {
    const store = new TuiViewStore();
    const first = createSession("conversation-1");
    store.initialize(snapshot("conversation-1"));
    const created: Array<ReturnType<typeof createSession>> = [];
    const controller = createController(first.session, store, createTrackingFactory(created));

    for (let index = 0; index < 5; index += 1) await controller.createNew();

    expect(first.session.release).not.toHaveBeenCalled();
    expect(created.every((item) => vi.mocked(item.session.release).mock.calls.length === 0)).toBe(
      true,
    );
    expect(controller.sessions()).toHaveLength(6);
  });
});
