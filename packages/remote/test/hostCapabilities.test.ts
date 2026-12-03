import { describe, expect, it } from "vitest";
import type { HostCommandPort } from "../src";
import { hostCapabilities } from "../src";
import { HOST_CAPABILITY_RULES, remoteCapabilitiesWithoutRule } from "../src/host/capabilities";
import { createFakeHostCommandPort } from "../src/testing";

/** 去掉所有可选能力，只留远端会话必需的端口方法。 */
function basePort(port: HostCommandPort): HostCommandPort {
  return {
    ...port,
    codingHost: undefined,
    listSessions: undefined,
    deleteSession: undefined,
    compactConversation: undefined,
    listSkills: undefined,
    listBots: undefined,
    selectBot: undefined,
    listModels: undefined,
    settings: undefined,
    applyModel: undefined,
  };
}

describe("host capabilities", () => {
  it("gives every protocol capability exactly one derivation rule", () => {
    expect(remoteCapabilitiesWithoutRule()).toEqual([]);

    const names = HOST_CAPABILITY_RULES.map(([capability]) => capability);
    expect(new Set(names).size).toBe(names.length);
  });

  it("derives only conversation from a port with no optional features", () => {
    const port = basePort(createFakeHostCommandPort());

    expect(hostCapabilities(port)).toEqual(["conversation"]);
  });

  it("derives one capability per implemented port method", () => {
    const fake = createFakeHostCommandPort();
    const port = basePort(fake);

    expect(hostCapabilities({ ...port, codingHost: true })).toEqual(["conversation", "coding"]);
    expect(hostCapabilities({ ...port, listSessions: fake.listSessions })).toEqual([
      "conversation",
      "sessions",
    ]);
    expect(hostCapabilities({ ...port, settings: fake.settings })).toEqual([
      "conversation",
      "model-settings",
      "model-saved",
    ]);
    expect(
      hostCapabilities({ ...port, listBots: fake.listBots, selectBot: fake.selectBot }),
    ).toEqual(["conversation", "multi-bot"]);
    expect(hostCapabilities({ ...port, deleteSession: async () => {} })).toEqual([
      "conversation",
      "session-delete",
    ]);
    expect(
      hostCapabilities({
        ...port,
        compactConversation: () => Promise.reject(new Error("unused")),
      }),
    ).toEqual(["conversation", "compaction"]);
    expect(hostCapabilities({ ...port, listSkills: async () => [] })).toEqual([
      "conversation",
      "skills",
    ]);
  });

  it("requires both bot methods before declaring multi-bot", () => {
    const fake = createFakeHostCommandPort();
    const port = basePort(fake);

    expect(hostCapabilities({ ...port, listBots: fake.listBots })).toEqual(["conversation"]);
    expect(hostCapabilities({ ...port, selectBot: fake.selectBot })).toEqual(["conversation"]);
  });

  it("requires saved and activateSaved together before declaring model-saved", () => {
    const fake = createFakeHostCommandPort();
    const port = basePort(fake);
    const settings = fake.settings;
    if (settings === undefined) throw new Error("fake host must expose settings");
    const { saved: _saved, activateSaved: _activateSaved, ...settingsWithoutSaved } = settings;

    expect(hostCapabilities({ ...port, settings: settingsWithoutSaved })).toEqual([
      "conversation",
      "model-settings",
    ]);
  });

  it("never declares orchestration capabilities no host implements", () => {
    const capabilities = hostCapabilities(createFakeHostCommandPort());

    expect(capabilities).not.toContain("team");
    expect(capabilities).not.toContain("handoff");
  });
});
