import type { CodingHost } from "@answra/agent/composition";
import { describe, expect, it, vi } from "vitest";
import { createAgentCodingSessionHost } from "../../src/adapters/agentCodingHost";

describe("agent coding host adapter", () => {
  it("delegates session deletion to the host composite instead of the catalog alone", async () => {
    const deleteConversation = vi.fn(async () => undefined);
    const host = { deleteConversation } as unknown as CodingHost;

    const sessionHost = createAgentCodingSessionHost(host);
    await sessionHost.deleteSession?.("conversation-1");

    expect(deleteConversation).toHaveBeenCalledWith("conversation-1");
  });
});
