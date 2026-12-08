import type { ConversationSessionCatalog } from "@answra/agent/composition";
import type { HostCommandPort, HostModelSettingsPort } from "@answra/remote";
import { hostCapabilities } from "@answra/remote";
import type { ConversationModelConfig } from "@answra/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelSettings, ModelSettingsSnapshot } from "../../../src/model/ports";
import { createRemoteCodingHost } from "../../../src/remote/host/commandPort";

const MODEL: ConversationModelConfig = {
  chat: { baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", auth: "local" },
  answer: { baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", auth: "local" },
};

function createSettings(): ModelSettings {
  let snapshot: ModelSettingsSnapshot = {
    source: "local",
    local: { baseUrl: MODEL.chat.baseUrl, chatModel: MODEL.chat.model },
    configured: true,
  };
  return {
    resolve: vi.fn(async () => MODEL),
    snapshot: vi.fn(async () => snapshot),
    addLocal: vi.fn(async (input) => {
      snapshot = {
        source: "local",
        local: { baseUrl: input.baseUrl, chatModel: input.chatModel },
        configured: true,
      };
      return MODEL;
    }),
    switchChatModel: vi.fn(async (chatModel) => {
      snapshot = { ...snapshot, local: { ...snapshot.local, chatModel } };
      return MODEL;
    }),
    setReasoning: vi.fn(async (level) => {
      snapshot = {
        ...snapshot,
        ...(level === undefined ? { reasoning: undefined } : { reasoning: level }),
      };
      return MODEL;
    }),
    clearLocal: vi.fn(async () => {
      snapshot = { source: "cloud", local: { baseUrl: "", chatModel: "" }, configured: false };
    }),
    savedModels: vi.fn(async () => ({
      current: {
        providerId: "custom",
        baseUrl: MODEL.chat.baseUrl,
        model: MODEL.chat.model,
      },
      saved: [],
    })),
    activateSaved: vi.fn(async () => MODEL),
  };
}

const hosts: Array<{ dispose(): void }> = [];

/** 测试断言 CLI host 必须暴露模型设置，缺省即回归。 */
function requireSettings(port: HostCommandPort): HostModelSettingsPort {
  if (port.settings === undefined) throw new Error("CLI host must expose model settings");
  return port.settings;
}

function requireApplyModel(port: HostCommandPort): NonNullable<HostCommandPort["applyModel"]> {
  if (port.applyModel === undefined) throw new Error("CLI host must apply models");
  return port.applyModel;
}

function createModelDeps(models: readonly string[] = ["local-model"]) {
  const read = vi.fn(async () => "sk-host");
  const list = vi.fn(async () => models);
  return {
    modelCredentials: {
      read,
      write: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    },
    modelCatalog: { list },
    read,
    list,
  };
}

afterEach(() => {
  for (const host of hosts) host.dispose();
  hosts.length = 0;
});

describe("remote CLI host adapter", () => {
  it("maps snapshots, settings and model application to the coding host", async () => {
    const settings = createSettings();
    const host = createRemoteCodingHost({
      workspaceRoot: process.cwd(),
      modelSettings: settings,
      ...createModelDeps(),
      resolveAccessToken: async () => "",
    });
    hosts.push(host);

    const created = await host.port.createConversation("conversation-1");
    expect(created.conversationId).toBe("conversation-1");
    expect((await host.port.snapshot("conversation-1")).conversationId).toBe("conversation-1");

    expect(await requireSettings(host.port).snapshot()).toMatchObject({
      chatModel: "local-model",
      configured: true,
    });
    expect(
      await requireSettings(host.port).addLocal({
        baseUrl: "http://127.0.0.1:4321/v1",
        chatModel: "next-model",
      }),
    ).toMatchObject({ chatModel: "next-model", configured: true });

    requireApplyModel(host.port)(MODEL);
    expect(hostCapabilities(host.port)).toEqual([
      "conversation",
      "coding",
      "compaction",
      "skills",
      "model-settings",
      "model-saved",
    ]);
  });

  it("re-resolves the model key for every send so provider switches apply", async () => {
    const resolveAccessToken = vi.fn(async () => "sk-current");
    const host = createRemoteCodingHost({
      workspaceRoot: process.cwd(),
      modelSettings: createSettings(),
      ...createModelDeps(),
      resolveAccessToken,
    });
    hosts.push(host);
    requireApplyModel(host.port)(MODEL);

    const send = () =>
      host.port.send({
        operation: "chat.send",
        conversationId: "conversation-1",
        request: { text: "hello", images: [] },
      });

    await host.port.createConversation("conversation-1");
    await send();
    await send();

    expect(resolveAccessToken).toHaveBeenCalledTimes(3);
  });

  it("lists models with the host's own key without exposing it", async () => {
    const deps = createModelDeps(["remote-a", "remote-b"]);
    const host = createRemoteCodingHost({
      workspaceRoot: process.cwd(),
      modelSettings: createSettings(),
      ...deps,
      resolveAccessToken: async () => "",
    });
    hosts.push(host);

    await expect(host.port.listModels?.()).resolves.toEqual(["remote-a", "remote-b"]);
    expect(deps.list).toHaveBeenCalledWith({
      baseUrl: MODEL.chat.baseUrl,
      apiKey: "sk-host",
    });
  });

  it("lists coding sessions from the injected catalog", async () => {
    const list = vi.fn(async () => ({ items: [], nextCursor: undefined }));
    const catalog = {
      list,
      getSession: vi.fn(),
      delete: vi.fn(),
    } as unknown as ConversationSessionCatalog;
    const host = createRemoteCodingHost({
      workspaceRoot: process.cwd(),
      modelSettings: createSettings(),
      ...createModelDeps(),
      resolveAccessToken: async () => "",
      catalog,
    });
    hosts.push(host);

    await host.port.listSessions?.({ cursor: "cursor-1", limit: 5 });

    expect(list).toHaveBeenCalledWith({
      scope: "coding",
      workspaceRoot: process.cwd(),
      cursor: "cursor-1",
      limit: 5,
    });
    expect(hostCapabilities(host.port)).toEqual([
      "conversation",
      "coding",
      "sessions",
      "session-delete",
      "compaction",
      "skills",
      "model-settings",
      "model-saved",
    ]);
  });

  it("omits session history when the host has no catalog", () => {
    const host = createRemoteCodingHost({
      workspaceRoot: process.cwd(),
      modelSettings: createSettings(),
      ...createModelDeps(),
      resolveAccessToken: async () => "",
    });
    hosts.push(host);

    expect(host.port.listSessions).toBeUndefined();
    expect(host.port.deleteSession).toBeUndefined();
    expect(hostCapabilities(host.port)).toEqual([
      "conversation",
      "coding",
      "compaction",
      "skills",
      "model-settings",
      "model-saved",
    ]);
  });

  it("rejects unsupported team send before touching the coding runtime", async () => {
    const host = createRemoteCodingHost({
      workspaceRoot: process.cwd(),
      modelSettings: createSettings(),
      ...createModelDeps(),
      resolveAccessToken: async () => "",
    });
    hosts.push(host);

    await expect(
      host.port.send({
        operation: "team.send",
        conversationId: "conversation-1",
        teamId: "team-1",
        request: { text: "hello", images: [] },
      }),
    ).rejects.toMatchObject({ code: "invalid-command" });
  });
});
