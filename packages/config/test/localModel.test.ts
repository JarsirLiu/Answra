import { describe, expect, it } from "vitest";
import { mergeLocalModel, normalizeLocalModel } from "../src";

describe("local model helpers", () => {
  it("trims fields, strips trailing slashes, and drops an empty answer model", () => {
    expect(
      normalizeLocalModel({
        baseUrl: " http://127.0.0.1:1234/v1/// ",
        chatModel: " qwen ",
        answerModel: "  ",
      }),
    ).toEqual({ baseUrl: "http://127.0.0.1:1234/v1", chatModel: "qwen" });
  });

  it("drops the previous answer model when the endpoint changes", () => {
    // answerModel 属于端点：换厂商后旧 ID 在新端点上通常不存在。
    expect(
      mergeLocalModel(
        { baseUrl: "http://old/v1", chatModel: "old", answerModel: "old-vl" },
        { baseUrl: "http://new/v1/", chatModel: "new" },
      ),
    ).toEqual({ baseUrl: "http://new/v1", chatModel: "new" });
  });

  it("keeps the answer model when only the chat model changes", () => {
    expect(
      mergeLocalModel(
        { baseUrl: "http://127.0.0.1:1234/v1", chatModel: "old", answerModel: "qwen-vl" },
        { baseUrl: "http://127.0.0.1:1234/v1", chatModel: "new" },
      ),
    ).toEqual({
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "new",
      answerModel: "qwen-vl",
    });
  });

  it("keeps an explicitly submitted answer model even when the endpoint changes", () => {
    expect(
      mergeLocalModel(
        { baseUrl: "http://old/v1", chatModel: "old", answerModel: "old-vl" },
        { baseUrl: "http://new/v1", chatModel: "new", answerModel: "new-vl" },
      ),
    ).toEqual({ baseUrl: "http://new/v1", chatModel: "new", answerModel: "new-vl" });
  });

  it("keeps the local endpoint when switching the source to cloud", () => {
    expect(
      mergeLocalModel(
        { baseUrl: "http://127.0.0.1:1234/v1", chatModel: "qwen", answerModel: "qwen-vl" },
        { baseUrl: "", chatModel: "" },
      ),
    ).toEqual({
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "qwen",
      answerModel: "qwen-vl",
    });
  });

  it("keeps a catalog provider id and keeps an explicit custom id", () => {
    expect(
      normalizeLocalModel({
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "deepseek-chat",
      }),
    ).toEqual({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    // 显式 custom 必须落盘：端点恰好是某家官方地址时，丢掉它会在读盘时反查成那家。
    expect(
      normalizeLocalModel({
        providerId: "custom",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "m",
      }),
    ).toEqual({ providerId: "custom", baseUrl: "https://api.deepseek.com/v1", chatModel: "m" });
  });

  it("preserves the current provider when only the model changes", () => {
    expect(
      mergeLocalModel(
        { providerId: "qwen", baseUrl: "http://old/v1", chatModel: "old" },
        { baseUrl: "http://old/v1", chatModel: "new" },
      ),
    ).toEqual({ providerId: "qwen", baseUrl: "http://old/v1", chatModel: "new" });
  });

  it("keeps an explicitly submitted provider id on a changed endpoint", () => {
    // CLI `/provider` 会把表单身份一起提交：自定义端点即使等于官方地址也必须留成 custom。
    expect(
      mergeLocalModel(
        { providerId: "qwen", baseUrl: "http://old/v1", chatModel: "old" },
        {
          providerId: "custom",
          baseUrl: "https://api.deepseek.com/v1",
          chatModel: "deepseek-chat",
        },
      ),
    ).toEqual({
      providerId: "custom",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
  });

  it("re-infers the provider when the endpoint changes", () => {
    // 调用方没带身份时（如 `answra config set`）：沿用上一家的 providerId 会把 Key 写到错 account。
    expect(
      mergeLocalModel(
        { providerId: "qwen", baseUrl: "http://old/v1", chatModel: "old" },
        { baseUrl: "https://api.deepseek.com/v1", chatModel: "deepseek-chat" },
      ),
    ).toEqual({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
    });
    expect(
      mergeLocalModel(
        {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          chatModel: "qwen-max",
        },
        { baseUrl: "http://127.0.0.1:1234/v1", chatModel: "local" },
      ),
    ).toEqual({ baseUrl: "http://127.0.0.1:1234/v1", chatModel: "local" });
  });

  it("infers the provider from a catalog endpoint when the id is absent", () => {
    expect(normalizeLocalModel({ baseUrl: "https://api.deepseek.com/v1", chatModel: "m" })).toEqual(
      {
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        chatModel: "m",
      },
    );
    expect(normalizeLocalModel({ baseUrl: "http://127.0.0.1:1234/v1", chatModel: "m" })).toEqual({
      baseUrl: "http://127.0.0.1:1234/v1",
      chatModel: "m",
    });
  });

  it("treats whitespace-only patch fields as absent", () => {
    expect(
      mergeLocalModel(
        { baseUrl: "http://127.0.0.1:1234/v1", chatModel: "qwen" },
        { baseUrl: " ", chatModel: " " },
      ),
    ).toEqual({ baseUrl: "http://127.0.0.1:1234/v1", chatModel: "qwen" });
  });
});
