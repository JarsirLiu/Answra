import { describe, expect, it } from "vitest";
import { isInterviewAvailable } from "../../src/release";

describe("interview runtime availability", () => {
  it("stays available in development regardless of the active profile", () => {
    expect(isInterviewAvailable(false, [])).toBe(true);
    expect(isInterviewAvailable(false, ["answer"])).toBe(true);
  });

  it("follows the release feature bit in packaged builds", () => {
    expect(isInterviewAvailable(true, ["interview"])).toBe(true);
    expect(isInterviewAvailable(true, ["answer", "chat"])).toBe(false);
    expect(isInterviewAvailable(true, [])).toBe(false);
  });
});
