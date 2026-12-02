import {
  createRemoteCredentialRecord,
  generateRemoteAccessKey,
  type RemoteCredentialStore,
} from "@answra/remote";
import type { RemoteWelcome } from "@answra/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteControllerStateStore } from "../../../src/remote/controller/stateStore";
import { TuiViewStore } from "../../../src/tui/app/viewStore";
import { connectRemoteTarget } from "../../../src/tui/targets/remoteTarget";

const startRemoteController = vi.hoisted(() => vi.fn());

vi.mock("@answra/remote-node", () => ({ startRemoteController }));

const NOW = new Date("2026-12-02T00:00:00.000Z");

function snapshot(conversationId: string) {
  return { conversationId, lastSeq: 0, messages: [] };
}

function createWelcome(): RemoteWelcome {
  return {
    type: "welcome",
    protocolVersion: 1,
    sessionId: "session-1",
    hostId: "host-1",
    leaseId: "lease-1",
    capabilities: ["coding", "conversation", "skills"],
    workspaceRoot: "/remote",
  } as RemoteWelcome;
}

function createConnection() {
  const unsubscribe = () => () => {};
  return {
    state: () => "ready",
    onState: unsubscribe,
    onError: unsubscribe,
    onSession: unsubscribe,
    onSnapshot: unsubscribe,
    onFrame: unsubscribe,
    onLiveFrame: unsubscribe,
    applyModel: vi.fn(async () => {}),
    createConversation: vi.fn(async (conversationId: string) => snapshot(conversationId)),
    snapshot: vi.fn(async (conversationId: string) => snapshot(conversationId)),
    clearConversation: vi.fn(async (conversationId: string) => snapshot(conversationId)),
    listSessions: vi.fn(async () => ({ items: [] })),
    listSkills: vi.fn(async () => []),
    deleteSession: vi.fn(async () => {}),
    compactConversation: vi.fn(async (conversationId: string) => ({
      result: { status: "compacted" as const },
      snapshot: snapshot(conversationId),
    })),
    send: vi.fn(),
    waitQueueStart: vi.fn(),
    waitQueue: vi.fn(),
    cancel: vi.fn(async () => {}),
    readFrames: vi.fn(async () => []),
    listModels: vi.fn(async () => []),
    settings: () => ({
      snapshot: vi.fn(async () => ({
        source: "local" as const,
        baseUrl: "http://127.0.0.1:1234/v1",
        chatModel: "remote-model",
        configured: true,
      })),
      addLocal: vi.fn(),
      switchChatModel: vi.fn(),
      clearLocal: vi.fn(),
    }),
    close: vi.fn(),
  };
}

function createHandle(connection: ReturnType<typeof createConnection>) {
  const welcome = createWelcome();
  return {
    controllerId: "controller-1",
    sessionId: "session-1",
    state: () => "ready" as const,
    welcome: () => welcome,
    capabilities: () => welcome.capabilities,
    connection: () => connection,
    onState: () => () => {},
    onError: () => () => {},
    close: vi.fn(),
  };
}

function createCredentials(): RemoteCredentialStore {
  const record = createRemoteCredentialRecord(generateRemoteAccessKey({ now: NOW }).key, {
    savedAt: NOW,
  });
  return {
    read: vi.fn(async () => record),
    write: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  };
}

function createState(remembered?: string): RemoteControllerStateStore & {
  readLastConversation: ReturnType<typeof vi.fn>;
  writeLastConversation: ReturnType<typeof vi.fn>;
} {
  return {
    readLastConversation: vi.fn(async () => remembered),
    writeLastConversation: vi.fn(async () => {}),
  };
}

describe("connectRemoteTarget", () => {
  beforeEach(() => {
    startRemoteController.mockReset();
  });

  it("opens the conversation remembered for the host", async () => {
    const connection = createConnection();
    startRemoteController.mockResolvedValue(createHandle(connection));
    const store = new TuiViewStore();
    const state = createState("conversation-old");

    const { target } = await connectRemoteTarget({
      store,
      runtime: {} as never,
      credentials: createCredentials(),
      state,
      createConversationId: () => "conversation-new",
      requestCode: async () => "unused",
    });

    expect(state.readLastConversation).toHaveBeenCalledWith("host-1");
    expect(connection.createConversation).toHaveBeenCalledWith("conversation-old");
    expect(state.writeLastConversation).toHaveBeenCalledWith("host-1", "conversation-old");

    await target.controller.activate("conversation-2");
    expect(state.writeLastConversation).toHaveBeenLastCalledWith("host-1", "conversation-2");

    await target.dispose();
  });

  it("still connects when the remembered conversation cannot be read", async () => {
    const connection = createConnection();
    startRemoteController.mockResolvedValue(createHandle(connection));
    const store = new TuiViewStore();
    const state = createState();
    state.readLastConversation.mockRejectedValueOnce(new Error("状态文件损坏"));

    const { target } = await connectRemoteTarget({
      store,
      runtime: {} as never,
      credentials: createCredentials(),
      state,
      createConversationId: () => "conversation-new",
      requestCode: async () => "unused",
    });

    expect(connection.createConversation).toHaveBeenCalledWith("conversation-new");
    expect(store.getSnapshot().notifications.current?.text).toContain("无法读取远程会话位置");

    await target.dispose();
  });

  it("creates a new conversation when the host has no remembered one", async () => {
    const connection = createConnection();
    startRemoteController.mockResolvedValue(createHandle(connection));
    const store = new TuiViewStore();
    const state = createState();

    const { target } = await connectRemoteTarget({
      store,
      runtime: {} as never,
      credentials: createCredentials(),
      state,
      createConversationId: () => "conversation-new",
      requestCode: async () => "unused",
    });

    expect(connection.createConversation).toHaveBeenCalledWith("conversation-new");
    expect(state.writeLastConversation).toHaveBeenCalledWith("host-1", "conversation-new");

    await target.dispose();
  });
});
