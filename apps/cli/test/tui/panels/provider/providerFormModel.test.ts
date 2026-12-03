import { describe, expect, it } from "vitest";
import {
  displayProviderValue,
  type ProviderFormData,
  providerApiKeyUpdate,
  providerBaseUrlLocked,
  providerFormFields,
  providerFormFromData,
  providerSaveInput,
  validateProviderForm,
} from "../../../../src/tui/panels/provider/providerFormModel";

function data(overrides: Partial<ProviderFormData> = {}): ProviderFormData {
  return {
    providerId: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    chatModel: "deepseek-chat",
    apiKey: "",
    hasKey: false,
    canEditKey: true,
    ...overrides,
  };
}

describe("providerFormModel", () => {
  it("locks the endpoint for catalog vendors and leaves custom editable", () => {
    expect(providerBaseUrlLocked(data())).toBe(true);
    expect(providerBaseUrlLocked(data({ providerId: "custom" }))).toBe(false);
  });

  it("shows the key field only when the target can edit keys", () => {
    expect(providerFormFields(data())).toEqual(["baseUrl", "chatModel", "apiKey"]);
    expect(providerFormFields(data({ canEditKey: false }))).toEqual(["baseUrl", "chatModel"]);
  });

  it("does not expose the desktop answer model but preserves it on save", () => {
    const form = data({ answerModel: "deepseek-reasoner" });
    expect(providerFormFields(form)).not.toContain("answerModel");

    const input = providerSaveInput(
      { baseUrl: "https://api.deepseek.com/v1", chatModel: "deepseek-chat", apiKey: "" },
      form,
    );
    expect(input.answerModel).toBe("deepseek-reasoner");
  });

  it("requires a custom endpoint and a chat model", () => {
    const custom = data({ providerId: "custom", baseUrl: "" });
    expect(validateProviderForm({ baseUrl: "", chatModel: "m", apiKey: "" }, custom)).toBe(
      "请填写 Base URL。",
    );
    expect(
      validateProviderForm(
        { baseUrl: "http://127.0.0.1:1234/v1", chatModel: " ", apiKey: "" },
        custom,
      ),
    ).toBe("请填写 Chat 模型 ID。");
  });

  it("keeps the preset endpoint for catalog vendors even if the form value drifts", () => {
    const input = providerSaveInput(
      {
        baseUrl: "https://evil.example/v1",
        chatModel: "deepseek-chat",
        apiKey: "",
      },
      data(),
    );

    expect(input).toMatchObject({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      chatModel: "deepseek-chat",
      apiKey: { kind: "keep" },
    });
    expect(input.answerModel).toBeUndefined();
  });

  it("uses the typed endpoint for a custom vendor", () => {
    const input = providerSaveInput(
      { baseUrl: " http://127.0.0.1:8000/v1 ", chatModel: "m", apiKey: "" },
      data({ providerId: "custom", baseUrl: "" }),
    );

    expect(input).toMatchObject({
      providerId: "custom",
      baseUrl: "http://127.0.0.1:8000/v1",
    });
    expect(input.answerModel).toBeUndefined();
  });

  it("turns key edits into keep, clear, or set intents", () => {
    expect(providerApiKeyUpdate("", "")).toEqual({ kind: "keep" });
    expect(providerApiKeyUpdate("sk-old", "sk-old")).toEqual({ kind: "keep" });
    expect(providerApiKeyUpdate("", "sk-old")).toEqual({ kind: "clear" });
    expect(providerApiKeyUpdate("-", "sk-old")).toEqual({ kind: "clear" });
    expect(providerApiKeyUpdate("sk-new", "sk-old")).toEqual({ kind: "set", value: "sk-new" });
  });

  it("masks a stored key and keeps the endpoint readable", () => {
    const form = data({ apiKey: "sk-stored", hasKey: true });
    const values = providerFormFromData(form);

    expect(displayProviderValue("apiKey", values, form, false)).toBe("已保存");
    expect(displayProviderValue("baseUrl", values, form, false)).toBe(
      "https://api.deepseek.com/v1",
    );
  });
});
