import { describe, expect, it, vi } from "vitest";
import { listEndpointModels, validateModelCatalogRequest } from "../src/main/model/modelCatalog";

function response(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload };
}

describe("model catalog", () => {
  it("lists model ids from the endpoint with the provided key", async () => {
    const fetchImpl = vi.fn(async () =>
      response({ data: [{ id: "b-model" }, { id: "a-model" }, { id: "a-model" }] }),
    );

    const models = await listEndpointModels(
      { baseUrl: "https://api.example.com/v1", apiKey: "sk-test" },
      { fetchImpl },
    );

    expect(models).toEqual(["a-model", "b-model"]);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example.com/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer sk-test" }),
      }),
    );
  });

  it("does not send an auth header without a key", async () => {
    const fetchImpl = vi.fn(async () => response({ data: [] }));

    await listEndpointModels({ baseUrl: "http://127.0.0.1:1234/v1", apiKey: "" }, { fetchImpl });

    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("reports http failures with the status code", async () => {
    const fetchImpl = vi.fn(async () => response({}, false, 401));

    await expect(
      listEndpointModels({ baseUrl: "https://api.example.com/v1", apiKey: "bad" }, { fetchImpl }),
    ).rejects.toThrow("HTTP 401");
  });

  it("reports a malformed payload instead of an empty list", async () => {
    const fetchImpl = vi.fn(async () => response({ models: [] }));

    await expect(
      listEndpointModels({ baseUrl: "https://api.example.com/v1", apiKey: "" }, { fetchImpl }),
    ).rejects.toThrow("响应格式不正确");
  });

  it("aborts an endpoint that never answers", async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    await expect(
      listEndpointModels(
        { baseUrl: "https://api.example.com/v1", apiKey: "" },
        { fetchImpl, timeoutMs: 5 },
      ),
    ).rejects.toThrow("超时");
  });
});

describe("model catalog request validation", () => {
  it("trims the endpoint and defaults the key to empty", () => {
    expect(validateModelCatalogRequest({ baseUrl: " https://api.example.com/v1/ " })).toEqual({
      baseUrl: "https://api.example.com/v1",
      apiKey: "",
    });
  });

  it("rejects empty and non-http endpoints", () => {
    expect(() => validateModelCatalogRequest({ baseUrl: "  ", apiKey: "" })).toThrow("端点地址");
    expect(() => validateModelCatalogRequest({ baseUrl: "file:///tmp/x", apiKey: "" })).toThrow(
      "http(s)",
    );
  });

  it("rejects a non-string key", () => {
    expect(() =>
      validateModelCatalogRequest({ baseUrl: "https://api.example.com/v1", apiKey: 1 }),
    ).toThrow("参数无效");
  });
});
