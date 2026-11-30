import { REMOTE_ICE_SERVERS_MAX } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";
import { selectRemoteIceServers } from "../src";

describe("selectRemoteIceServers", () => {
  it("returns an empty selection when the server omits iceServers", () => {
    expect(selectRemoteIceServers(undefined)).toEqual({ iceServers: [], ignored: 0 });
  });

  it("keeps only stun urls and counts rejected entries", () => {
    const result = selectRemoteIceServers([
      "stun:example.test:3478",
      "turn:relay.test:3478",
      "not a url",
      "stun:example.test:99999",
      "stun:other.test",
    ]);

    expect(result.iceServers).toEqual(["stun:example.test:3478", "stun:other.test"]);
    expect(result.ignored).toBe(3);
  });

  it("drops duplicate entries and counts them as ignored", () => {
    const result = selectRemoteIceServers(["stun:a.test", "stun:a.test"]);

    expect(result.iceServers).toEqual(["stun:a.test"]);
    expect(result.ignored).toBe(1);
  });

  it("truncates to the configured maximum and counts the remainder", () => {
    const raw = Array.from(
      { length: REMOTE_ICE_SERVERS_MAX + 2 },
      (_, index) => `stun:stun${index}.test:3478`,
    );

    const result = selectRemoteIceServers(raw);

    expect(result.iceServers).toHaveLength(REMOTE_ICE_SERVERS_MAX);
    expect(result.iceServers[0]).toBe("stun:stun0.test:3478");
    expect(result.ignored).toBe(2);
  });
});
