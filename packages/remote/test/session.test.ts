import type {
  ConversationSnapshot,
  LiveFrame,
  RemoteWelcome,
  SessionFrame,
} from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import {
  createRemoteCredentialRecord,
  createRemoteHostAccessKeyRecord,
  generateRemoteAccessKey,
  RemoteControllerSession,
  RemoteHostSession,
} from "../src";
import {
  createFakeConversationSnapshot,
  createFakeHostCommandPort,
  createFakeLiveFrame,
  createFakeModelConfig,
  createFakeRemoteLinkPair,
  createFakeSessionFrame,
  createMemoryHostKeyStore,
  type FakeHostCommandPort,
  flushFakeRemoteLink,
} from "../src/testing";

const NOW = new Date("2026-11-13T00:00:00.000Z");

async function createSessions(
  options: {
    credentialKey?: string;
    hostNow?: Date;
    revokedAt?: string;
    models?: readonly string[];
    hostPort?: FakeHostCommandPort;
  } = {},
) {
  const generated = generateRemoteAccessKey({ now: NOW });
  const record = {
    ...(await createRemoteHostAccessKeyRecord(generated)),
    ...(options.revokedAt === undefined ? {} : { revokedAt: options.revokedAt }),
  };
  const credential = createRemoteCredentialRecord(options.credentialKey ?? generated.key, {
    savedAt: NOW,
  });
  const hostPort =
    options.hostPort ??
    createFakeHostCommandPort(options.models === undefined ? {} : { models: options.models });
  const link = createFakeRemoteLinkPair();
  const host = new RemoteHostSession({
    host: hostPort,
    link: link.host,
    hostKeys: createMemoryHostKeyStore([record]),
    hostId: "host-1",
    workspaceRoot: "D:/workspace",
    now: () => options.hostNow ?? NOW,
  });
  const controller = new RemoteControllerSession({
    link: link.controller,
    sessionId: "session-1",
    peerId: "controller-1",
    credential,
  });
  return { controller, host, hostPort, link };
}

function chatSend(conversationId: string) {
  return {
    operation: "chat.send" as const,
    conversationId,
    request: { text: "hello", images: [] },
  };
}

describe("remote host/controller sessions", () => {
  it("handshakes and exposes host capabilities and model settings", async () => {
    const { controller, host, link } = await createSessions();

    const welcome: RemoteWelcome = await controller.connect();

    expect(welcome).toMatchObject({
      type: "welcome",
      protocolVersion: 1,
      sessionId: "session-1",
      hostId: "host-1",
      workspaceRoot: "D:/workspace",
      capabilities: [
        "conversation",
        "coding",
        "sessions",
        "session-delete",
        "compaction",
        "skills",
        "multi-bot",
        "model-settings",
        "model-saved",
      ],
    });
    expect(welcome.leaseId).toMatch(/^lease-/);
    expect(welcome.modelSettings?.chatModel).toBe("local-model");
    expect(controller.state()).toBe("ready");
    expect(controller.capabilities()).toEqual([
      "conversation",
      "coding",
      "sessions",
      "session-delete",
      "compaction",
      "skills",
      "multi-bot",
      "model-settings",
      "model-saved",
    ]);

    controller.close();
    host.close();
    link.disconnect();
  });

  it("lists saved models and activates one through the host port", async () => {
    const { controller, host, link } = await createSessions({
      hostPort: createFakeHostCommandPort({
        savedModels: [
          {
            providerId: "deepseek",
            baseUrl: "https://api.deepseek.com/v1",
            model: "deepseek-chat",
          },
        ],
      }),
    });
    await controller.connect();
    const settings = controller.settings();
    if (settings.saved === undefined || settings.activateSaved === undefined) {
      throw new Error("fake host must expose saved model switching");
    }

    expect(await settings.saved()).toEqual({
      current: {
        providerId: "custom",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
      },
      saved: [
        {
          providerId: "deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
        },
      ],
    });

    await settings.activateSaved({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
    });

    expect(await settings.snapshot()).toMatchObject({
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    expect(await settings.saved()).toEqual({
      current: {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
      },
      saved: [],
    });

    controller.close();
    host.close();
    link.disconnect();
  });

  it("routes conversation, send, cancel and bot commands to the host port", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    await controller.connect();

    const created = await controller.createConversation("conversation-2");
    expect(created).toMatchObject({ conversationId: "conversation-2", messages: [] });

    const result = await controller.send(chatSend("conversation-2"));
    expect(result).toMatchObject({ status: "started", turnId: "turn-1", position: 0 });
    expect(hostPort.sentCommands).toEqual([chatSend("conversation-2")]);

    if (result.status !== "started") throw new Error("expected started result");
    await controller.cancel("conversation-2", result.turnId);
    expect(hostPort.cancelledTurnIds).toEqual(["turn-1"]);
    expect(hostPort.cancelledConversationIds).toEqual(["conversation-2"]);

    const cleared = await controller.clearConversation("conversation-2");
    expect(cleared.messages).toEqual([]);

    const snapshot = await controller.snapshot("conversation-2");
    expect(snapshot.conversationId).toBe("conversation-2");

    const sessions = await controller.listSessions({ limit: 50 });
    expect(sessions.items[0]).toMatchObject({
      conversationId: "conversation-1",
      scope: "conversation",
    });

    const bots = await controller.listBots();
    expect(bots[0]?.id).toBe("coding.engineer");

    await controller.selectBot("conversation-2", "coding.engineer");

    controller.close();
    host.close();
    link.disconnect();
  });

  it("routes delete, compaction and skill commands to the host port", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    await controller.connect();

    await controller.deleteSession("conversation-2");
    expect(hostPort.deletedConversationIds).toEqual(["conversation-2"]);

    const compacted = await controller.compactConversation("conversation-2", "保留迁移决定");
    expect(compacted.result.status).toBe("compacted");
    expect(compacted.snapshot.conversationId).toBe("conversation-2");
    expect(hostPort.compactedConversations).toEqual([
      { conversationId: "conversation-2", instructions: "保留迁移决定" },
    ]);

    await expect(controller.listSkills()).resolves.toEqual([]);

    controller.close();
    host.close();
    link.disconnect();
  });

  it("returns invalid-command when the host does not implement a command", async () => {
    const full = createFakeHostCommandPort();
    const limited: FakeHostCommandPort = {
      ...full,
      deleteSession: undefined,
      compactConversation: undefined,
      listSkills: undefined,
    };
    const { controller, host, link } = await createSessions({ hostPort: limited });
    await controller.connect();

    await expect(controller.deleteSession("conversation-2")).rejects.toMatchObject({
      code: "invalid-command",
    });
    await expect(controller.compactConversation("conversation-2")).rejects.toMatchObject({
      code: "invalid-command",
    });
    await expect(controller.listSkills()).rejects.toMatchObject({ code: "invalid-command" });

    controller.close();
    host.close();
    link.disconnect();
  });

  it("maps model settings and model application to the host", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    await controller.connect();

    expect((await controller.settings().snapshot()).configured).toBe(true);

    const added = await controller.settings().addLocal({
      providerId: "custom",
      baseUrl: "http://127.0.0.1:4321/v1",
      chatModel: "new-model",
    });
    // 厂商身份必须原样过线：host 少了它会把自定义端点反查成目录厂商。
    expect(hostPort.addedLocalInputs).toEqual([
      { providerId: "custom", baseUrl: "http://127.0.0.1:4321/v1", chatModel: "new-model" },
    ]);
    expect(added).toMatchObject({
      source: "local",
      baseUrl: "http://127.0.0.1:4321/v1",
      chatModel: "new-model",
      configured: true,
    });

    expect((await controller.settings().switchChatModel("next-model")).chatModel).toBe(
      "next-model",
    );
    expect((await controller.settings().clearLocal()).configured).toBe(false);

    await controller.applyModel(createFakeModelConfig());
    expect(hostPort.appliedModels).toHaveLength(1);

    controller.close();
    host.close();
    link.disconnect();
  });

  it("lists models through the host port", async () => {
    const { controller, host, link } = await createSessions({
      models: ["remote-model-a", "remote-model-b"],
    });
    await controller.connect();

    await expect(controller.listModels()).resolves.toEqual(["remote-model-a", "remote-model-b"]);

    controller.close();
    host.close();
    link.disconnect();
  });

  it("rejects the model catalog when the host does not expose it", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    delete hostPort.listModels;
    await controller.connect();

    await expect(controller.listModels()).rejects.toMatchObject({ code: "invalid-command" });

    controller.close();
    host.close();
    link.disconnect();
  });

  it("streams host snapshots, durable frames and live frames after welcome", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    await controller.connect();

    const snapshots: ConversationSnapshot[] = [];
    const frames: SessionFrame[] = [];
    const liveFrames: LiveFrame[] = [];
    controller.onSnapshot((snapshot) => snapshots.push(snapshot));
    controller.onFrame((frame) => frames.push(frame));
    controller.onLiveFrame((frame) => liveFrames.push(frame));

    hostPort.emitSnapshot(
      createFakeConversationSnapshot({
        conversationId: "conversation-live",
        lastSeq: 3,
      }),
    );
    hostPort.emitFrame(createFakeSessionFrame(4));
    hostPort.emitLiveFrame(createFakeLiveFrame());
    await flushFakeRemoteLink();

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.conversationId).toBe("conversation-live");
    expect(snapshots[0]?.lastSeq).toBe(3);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ seq: 4, eventId: "frame-4" });
    expect(liveFrames).toHaveLength(1);
    expect(liveFrames[0]?.event).toMatchObject({ type: "text-delta", delta: "hello" });

    controller.close();
    host.close();
    link.disconnect();
  });

  it("rejects session list when the host does not expose history", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    delete hostPort.listSessions;
    await controller.connect();

    await expect(controller.listSessions()).rejects.toMatchObject({
      code: "invalid-command",
    });

    controller.close();
    host.close();
    link.disconnect();
  });

  it("rejects commands after the controller closes", async () => {
    const { controller, host, link } = await createSessions();
    await controller.connect();

    controller.close();

    expect(controller.state()).toBe("closed");
    await expect(controller.snapshot("conversation-1")).rejects.toMatchObject({
      code: "remote-disconnected",
    });

    host.close();
    link.disconnect();
  });

  it("returns a stable command error when the host command fails", async () => {
    const { controller, host, hostPort, link } = await createSessions();
    hostPort.send = async () => {
      throw new Error("host failure");
    };
    await controller.connect();

    await expect(controller.send(chatSend("conversation-1"))).rejects.toMatchObject({
      code: "internal",
    });

    controller.close();
    host.close();
    link.disconnect();
  });

  it("does not route commands before authentication", async () => {
    const { host, hostPort, link } = await createSessions();

    link.controller.send({
      type: "hello",
      protocolVersion: 1,
      role: "controller",
      sessionId: "session-1",
      peerId: "controller-1",
      capabilities: ["coding"],
    });
    link.controller.send({
      type: "command",
      requestId: "request-1",
      command: { type: "send", command: chatSend("conversation-1") },
    });
    await flushFakeRemoteLink();

    expect(hostPort.sentCommands).toEqual([]);
    host.close();
    link.disconnect();
  });

  it("rejects a wrong key before sending welcome", async () => {
    const wrongKey = generateRemoteAccessKey({ now: NOW }).key;
    const { controller, host, link } = await createSessions({ credentialKey: wrongKey });

    await expect(controller.connect()).rejects.toMatchObject({ code: "unauthorized" });
    expect(controller.state()).toBe("closed");

    host.close();
    link.disconnect();
  });

  it("rejects revoked and expired keys with stable codes", async () => {
    const revoked = await createSessions({ revokedAt: NOW.toISOString() });
    await expect(revoked.controller.connect()).rejects.toMatchObject({ code: "key-revoked" });
    revoked.host.close();
    revoked.link.disconnect();

    const expired = await createSessions({
      hostNow: new Date("2026-11-21T00:00:00.000Z"),
    });
    await expect(expired.controller.connect()).rejects.toMatchObject({ code: "key-expired" });
    expired.host.close();
    expired.link.disconnect();
  });
});
