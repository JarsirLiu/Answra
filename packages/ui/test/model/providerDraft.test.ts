import type { SavedModelSummary } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { savedEntryFor } from "../../src/model/providerDraft";

const saved: SavedModelSummary[] = [
  { providerId: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  {
    providerId: "custom",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
  },
];

describe("savedEntryFor", () => {
  it("finds a catalog entry by provider id", () => {
    expect(savedEntryFor(saved, "deepseek")).toEqual(saved[0]);
  });

  it("returns nothing when the provider was never saved", () => {
    expect(savedEntryFor(saved, "qwen")).toBeUndefined();
  });

  it("finds the single custom entry regardless of the form endpoint", () => {
    // custom 共用一把 Key、只存一条；端点由激活后的表单呈现，不参与下拉匹配。
    expect(savedEntryFor(saved, "custom")).toEqual(saved[1]);
    expect(savedEntryFor([], "custom")).toBeUndefined();
  });
});
