import { describe, expect, it } from "vitest";
import { windowIdentityKey } from "../../src/main/computer/windowIdentity";

const base = {
  nativeId: "100",
  processId: 42,
  processCreationTime: "133000000000000000",
};

describe("window identity policy", () => {
  it("produces distinct registry keys when a handle is reused with another identity", () => {
    expect(windowIdentityKey(base)).not.toBe(
      windowIdentityKey({ ...base, processCreationTime: "133000000000000001" }),
    );
    expect(windowIdentityKey(base)).not.toBe(windowIdentityKey({ ...base, processId: 43 }));
    expect(windowIdentityKey(base)).not.toBe(windowIdentityKey({ ...base, nativeId: "101" }));
    expect(windowIdentityKey(base)).toBe(windowIdentityKey({ ...base }));
  });
});
