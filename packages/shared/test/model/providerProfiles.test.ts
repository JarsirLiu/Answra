import { describe, expect, it } from "vitest";
import {
  isOpenCodeGoEndpoint,
  OPENCODE_GO_SESSION_HEADER,
  withChatProviderProfile,
} from "../../src/model";

function endpoint(baseUrl: string) {
  return { baseUrl, model: "m", auth: "local" as const };
}

describe("chat provider profiles", () => {
  it("adds the OpenCode Go session header and the host user agent", () => {
    for (const baseUrl of [
      "https://opencode.ai/inference/go/openai/v1",
      "https://opencode.ai/zen/go/v1",
    ]) {
      const result = withChatProviderProfile(endpoint(baseUrl), {
        userAgent: "Answra/0.1.0",
      });
      expect(result.headers).toEqual({ "User-Agent": "Answra/0.1.0" });
      expect(result.sessionHeader).toBe(OPENCODE_GO_SESSION_HEADER);
    }
  });

  it("keeps PAYG, other hosts and invalid addresses unchanged", () => {
    for (const baseUrl of [
      "https://opencode.ai/inference/openai/v1",
      "https://opencode.ai.evil.test/inference/go/v1",
      "https://api.deepseek.com/v1",
      "not a url",
    ]) {
      const input = endpoint(baseUrl);
      expect(withChatProviderProfile(input, { userAgent: "Answra/0.1.0" })).toBe(input);
    }
  });

  it("keeps explicit headers and session header", () => {
    const result = withChatProviderProfile(
      {
        ...endpoint("https://opencode.ai/inference/go/openai/v1"),
        headers: { "User-Agent": "custom/1.0", "X-Custom": "1" },
        sessionHeader: "x-session",
      },
      { userAgent: "Answra/0.1.0" },
    );
    expect(result.headers).toEqual({ "User-Agent": "custom/1.0", "X-Custom": "1" });
    expect(result.sessionHeader).toBe("x-session");
  });

  it("treats a blank session header as absent", () => {
    // Agent 侧把 trim 后空串当成没有会话头；Go 端点若被原样保留就会缺头被拒。
    for (const blank of ["", "   "]) {
      const result = withChatProviderProfile(
        { ...endpoint("https://opencode.ai/inference/go/openai/v1"), sessionHeader: blank },
        { userAgent: "Answra/0.1.0" },
      );
      expect(result.sessionHeader, JSON.stringify(blank)).toBe(OPENCODE_GO_SESSION_HEADER);
    }
  });

  it("omits the user agent when the host does not provide one", () => {
    const result = withChatProviderProfile(endpoint("https://opencode.ai/inference/go/openai/v1"));
    expect(result.headers).toBeUndefined();
    expect(result.sessionHeader).toBe(OPENCODE_GO_SESSION_HEADER);
  });

  it("recognizes only the OpenCode Go paths", () => {
    expect(isOpenCodeGoEndpoint("https://opencode.ai/inference/go/openai/v1")).toBe(true);
    expect(isOpenCodeGoEndpoint("https://opencode.ai/zen/go/v1")).toBe(true);
    expect(isOpenCodeGoEndpoint("https://opencode.ai/inference/openai/v1")).toBe(false);
    expect(isOpenCodeGoEndpoint("https://opencode.ai.example.com/inference/go/v1")).toBe(false);
    expect(isOpenCodeGoEndpoint("")).toBe(false);
  });
});
