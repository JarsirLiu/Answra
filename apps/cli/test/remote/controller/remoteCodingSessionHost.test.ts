import { type RemoteControllerConnection, RemoteOperationError, remoteError } from "@answra/remote";
import type {
  ConversationModelConfig,
  ConversationSendResult,
  ConversationSnapshot,
} from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import { createRemoteCodingSessionHost } from "../../../src/remote/controller/remoteCodingSessionHost";

const MODEL: ConversationModelConfig = {
  chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "remote-model", auth: "local" },
  answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "remote-model", auth: "local" },
};

const SNAPSHOT: ConversationSnapshot = {
  conversationId: "conversation-1",
  lastSeq: 0,
  messages: [],
  contextUsage: undefined,
} as unknown as ConversationSnapshot;

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

type ConnectionStub = RemoteControllerConnection & {
  emitState(state: string): void;
  emitSession(session: unknown): void;
};

function createConnection(overrides: Partial<RemoteControllerConnection> = {}): ConnectionStub {
  const stateListeners = new Set<(state: string) => void>();
  const sessionListeners = new Set<(session: unknown) => void>();
  let state = "ready";
  const base = {
    state: () => state,
    onState(listener: (next: string) => void) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onSession(listener: (session: unknown) => void) {
      sessionListeners.add(listener);
      return () => sessionListeners.delete(listener);
    },
    applyModel: vi.fn(),
    createConversation: vi.fn(async () => SNAPSHOT),
    snapshot: vi.fn(async () => SNAPSHOT),
    clearConversation: vi.fn(async () => SNAPSHOT),
    listSessions: vi.fn(async () => ({ items: [], nextCursor: undefined })),
    send: vi.fn(),
    waitQueueStart: vi.fn(),
    cancel: vi.fn(),
    waitQueue: vi.fn(async () => ({ queueId: "queue-1", outcome: "completed" })),
    readFrames: vi.fn(async () => []),
    close: vi.fn(() => {
      state = "closed";
    }),
    ...overrides,
  } as unknown as RemoteControllerConnection;
  return Object.assign(base, {
    emitState(next: string) {
      state = next;
      for (const listener of stateListeners) listener(next);
    },
    emitSession(session: unknown) {
      for (const listener of sessionListeners) listener(session);
    },
  });
}

describe("remoteCodingSessionHost", () => {
  it("maps started and queued sends to controller commands", async () => {
    const send = vi.fn(
      async (): Promise<ConversationSendResult> => ({
        status: "started",
        queueId: "queue-1",
        turnId: "turn-1",
        position: 0,
        snapshot: SNAPSHOT,
      }),
    );
    const connection = createConnection({ send });
    const host = createRemoteCodingSessionHost({ connection });

    await expect(
      host.send("conversation-1", { text: "hello", images: [] }, "ignored"),
    ).resolves.toEqual({ turnId: "turn-1" });
    expect(send).toHaveBeenCalledWith({
      operation: "chat.send",
      conversationId: "conversation-1",
      request: { text: "hello", images: [] },
    });
  });

  it("waits for queue start when the host queues a message", async () => {
    const waitQueueStart = vi.fn(async () => ({
      queueId: "queue-2",
      turnId: "turn-2",
      snapshot: SNAPSHOT,
    }));
    const connection = createConnection({
      send: vi.fn(async () => ({
        status: "queued" as const,
        queueId: "queue-2",
        position: 1,
      })),
      waitQueueStart,
    });
    const host = createRemoteCodingSessionHost({ connection });

    await expect(
      host.enqueue("conversation-1", { text: "later", images: [] }, ""),
    ).resolves.toMatchObject({ status: "queued", queueId: "queue-2" });
    await expect(host.send("conversation-1", { text: "now", images: [] }, "")).resolves.toEqual({
      turnId: "turn-2",
    });
    expect(waitQueueStart).toHaveBeenCalledWith("conversation-1", "queue-2");
  });

  it("returns the active turn for a steered send without waiting for a queue", async () => {
    const waitQueueStart = vi.fn();
    const connection = createConnection({
      send: vi.fn(async () => ({
        status: "steered" as const,
        turnId: "turn-1",
        position: 0 as const,
      })),
      waitQueueStart,
    });
    const host = createRemoteCodingSessionHost({ connection });

    await expect(
      host.send("conversation-1", { text: "inserted", images: [] }, ""),
    ).resolves.toEqual({ turnId: "turn-1" });
    expect(waitQueueStart).not.toHaveBeenCalled();
  });

  it("retries waitForTurn after a transient disconnect becomes ready again", async () => {
    let attempt = 0;
    const connection = createConnection();
    const waitQueue = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        connection.emitState("interrupted");
        throw new RemoteOperationError(remoteError("remote-disconnected", "disconnected", true));
      }
      return { queueId: "turn-1", outcome: "completed" };
    });
    Object.assign(connection, { waitQueue });
    const host = createRemoteCodingSessionHost({ connection });

    const waiting = host.waitForTurn("conversation-1", "turn-1");
    await flush();
    connection.emitState("ready");

    await expect(waiting).resolves.toBeUndefined();
    expect(waitQueue).toHaveBeenCalledTimes(2);
  });

  it("drops local workspaceRoot when listing remote sessions", async () => {
    const listSessions = vi.fn(async () => ({ items: [], nextCursor: "next" }));
    const host = createRemoteCodingSessionHost({
      connection: createConnection({ listSessions } as Partial<RemoteControllerConnection>),
    });

    await host.listSessions?.({ workspaceRoot: "D:\\local", cursor: "c1", limit: 10 });
    expect(listSessions).toHaveBeenCalledWith({ cursor: "c1", limit: 10 });
  });

  it("forwards delete, compaction and skill commands to the connection", async () => {
    const deleteSession = vi.fn(async () => {});
    const compactConversation = vi.fn(async () => ({
      result: { status: "compacted" as const },
      snapshot: SNAPSHOT,
    }));
    const skills = [
      {
        name: "answra-code",
        description: "工程规范",
        source: "workspace" as const,
        directory: "D:/repo/.agents/skills/answra-code",
      },
    ];
    const listSkills = vi.fn(async () => skills);
    const host = createRemoteCodingSessionHost({
      connection: createConnection({ deleteSession, compactConversation, listSkills }),
    });

    await host.deleteSession?.("conversation-1");
    expect(deleteSession).toHaveBeenCalledWith("conversation-1");

    await expect(
      host.compactConversation?.("conversation-1", "ignored", { instructions: "保留决定" }),
    ).resolves.toMatchObject({ result: { status: "compacted" } });
    expect(compactConversation).toHaveBeenCalledWith("conversation-1", "保留决定");

    await expect(host.listSkills?.()).resolves.toEqual(skills);
    expect(listSkills).toHaveBeenCalledTimes(1);
  });

  it("resyncs tracked conversations when a new session is established", async () => {
    const snapshot = vi.fn(async () => SNAPSHOT);
    const connection = createConnection({ snapshot });
    const onSnapshot = vi.fn();
    const host = createRemoteCodingSessionHost({ connection, onSnapshot });

    await host.createConversation("conversation-1");
    connection.emitSession({ snapshot });
    await flush();

    expect(snapshot).toHaveBeenCalledWith("conversation-1");
    expect(onSnapshot).toHaveBeenCalledWith(SNAPSHOT);
  });

  it("applies the last model again after reconnecting", async () => {
    const applyModel = vi.fn();
    const connection = createConnection({ applyModel });
    const host = createRemoteCodingSessionHost({ connection });

    host.configure(MODEL);
    await flush();
    expect(applyModel).toHaveBeenCalledTimes(1);
    applyModel.mockClear();
    connection.emitState("ready");
    await flush();

    expect(applyModel).toHaveBeenCalledWith(MODEL);
  });
});
