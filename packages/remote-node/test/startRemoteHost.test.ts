import {
  createFakeHostCommandPort,
  createFakeSignalingServer,
  createMemoryHostKeyStore,
} from "@answra/remote/testing";
import { describe, expect, it } from "vitest";
import { startRemoteHost } from "../src";

const EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();

describe("startRemoteHost STUN degradation", () => {
  it("keeps the host waiting and reports ignored STUN entries instead of failing", async () => {
    const server = createFakeSignalingServer();
    const statuses: string[] = [];
    const handle = await startRemoteHost({
      runtime: {
        signaling: {
          async requestTicket() {
            return {
              ticket: "one-time",
              expiresAt: EXPIRES_AT,
              iceServers: ["stun:example.test:3478", "turn:relay.test:3478"],
            };
          },
          openChannel: () => server.connect(),
        },
        timers: { after: () => () => undefined },
        createLink: () => {
          throw new Error("link must not be created before a controller joins");
        },
        createId: () => "host-1",
      },
      hostKeys: createMemoryHostKeyStore(),
      host: createFakeHostCommandPort(),
      workspaceRoot: "D:/workspace",
      roomId: "room-1",
      onStatus: (line) => statuses.push(line),
    });

    try {
      expect(handle.state()).toBe("waiting");
      expect(statuses.some((line) => line.includes("已忽略 1 条不可用的 STUN 地址"))).toBe(true);
    } finally {
      await handle.stop();
      server.disconnectAll();
    }
  });
});
