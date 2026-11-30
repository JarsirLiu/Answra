import { createFakeSignalingServer } from "@answra/remote/testing";
import { isRemoteStunUrl, remoteSignalingTicketSchema } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import { connectRemoteSignaling } from "../src/connectRemoteSignaling";
import { type FetchLike, requestRemoteSignalingTicket } from "../src/remoteSignalingService";

const EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
const ICE_SERVERS = ["stun:example.test:3478"] as const;

function fakeFetch(body: unknown): FetchLike {
  return async () =>
    ({
      ok: true,
      json: async () => body,
    }) as Response;
}

describe("remote signaling ICE server contract", () => {
  it("accepts stun URLs only, with an optional valid port", () => {
    expect(isRemoteStunUrl("stun:example.test:3478")).toBe(true);
    expect(isRemoteStunUrl("stun:1.2.3.4")).toBe(true);
    expect(isRemoteStunUrl("stun:[2001:db8::1]:3478")).toBe(true);
    expect(isRemoteStunUrl("turn:example.test:3478")).toBe(false);
    expect(isRemoteStunUrl("stun:example.test:99999")).toBe(false);
    expect(isRemoteStunUrl("http://example.test")).toBe(false);
  });

  it("keeps iceServers optional and structurally typed, without rejecting bad entries", () => {
    const base = { ticket: "one-time", expiresAt: EXPIRES_AT };
    expect(remoteSignalingTicketSchema.parse(base).iceServers).toBeUndefined();
    expect(
      remoteSignalingTicketSchema.parse({ ...base, iceServers: ICE_SERVERS }).iceServers,
    ).toEqual([...ICE_SERVERS]);
    expect(
      remoteSignalingTicketSchema.parse({
        ...base,
        iceServers: ["turn:relay.test", "not a url"],
      }).iceServers,
    ).toEqual(["turn:relay.test", "not a url"]);
    expect(() =>
      remoteSignalingTicketSchema.parse({ ...base, iceServers: "stun:example.test" }),
    ).toThrow();
    expect(() => remoteSignalingTicketSchema.parse({ ...base, extra: true })).toThrow();
  });

  it("exposes ticket iceServers from the HTTP response", async () => {
    const ticket = await requestRemoteSignalingTicket({
      accessToken: "token",
      fetch: fakeFetch({ ticket: "one-time", expiresAt: EXPIRES_AT, iceServers: ICE_SERVERS }),
    });
    expect(ticket.iceServers).toEqual([...ICE_SERVERS]);
  });

  it("does not fail the ticket when the server sends non-stun entries", async () => {
    const ticket = await requestRemoteSignalingTicket({
      accessToken: "token",
      fetch: fakeFetch({
        ticket: "one-time",
        expiresAt: EXPIRES_AT,
        iceServers: ["turn:relay.test", "not a url"],
      }),
    });
    expect(ticket.iceServers).toEqual(["turn:relay.test", "not a url"]);
  });

  it("filters ticket iceServers before handing them to the signaling connection", async () => {
    const server = createFakeSignalingServer();
    const connection = await connectRemoteSignaling({
      service: {
        async requestTicket() {
          return {
            ticket: "one-time",
            expiresAt: EXPIRES_AT,
            iceServers: [
              "stun:example.test:3478",
              "turn:relay.test:3478",
              "stun:example.test:3478",
            ],
          };
        },
        openChannel: () => server.connect(),
      },
      timers: { after: () => () => undefined },
      role: "host",
      roomId: "room-1",
      peerId: "host-1",
    });
    try {
      expect(connection.iceServers).toEqual([...ICE_SERVERS]);
      expect(connection.ignoredIceServers).toBe(2);
    } finally {
      connection.session.close();
      server.disconnectAll();
    }
  });
});
