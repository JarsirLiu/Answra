import { describe, expect, it } from "vitest";
import {
  providerLabel,
  providerPickerRows,
  providerPresetRows,
  providerTargetOf,
} from "../../../src/tui/panels/providerPresentation";

const deepseek = {
  providerId: "deepseek",
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
};
const qwen = {
  providerId: "qwen",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "qwen-max",
};

describe("providerPickerRows", () => {
  it("puts the current entry first, keeps saved order, and ends with add", () => {
    const rows = providerPickerRows({ current: deepseek, saved: [qwen] });

    expect(rows.map((row) => row.kind)).toEqual(["current", "saved", "add"]);
    expect(rows[0]).toMatchObject({ providerId: "deepseek", model: "deepseek-chat" });
    expect(rows[1]).toMatchObject({ providerId: "qwen", model: "qwen-max" });
  });

  it("still offers add when nothing is configured", () => {
    expect(providerPickerRows({ saved: [] })).toEqual([{ kind: "add" }]);
  });
});

describe("providerPresetRows", () => {
  it("lists the catalog in order and appends the custom endpoint", () => {
    const rows = providerPresetRows();

    expect(rows.map((row) => row.providerId)).toEqual([
      "nvidia",
      "openai",
      "deepseek",
      "qwen",
      "moonshot",
      "minimax",
      "custom",
    ]);
    expect(rows.at(-1)).toEqual({
      providerId: "custom",
      label: "自定义端点…",
      baseUrl: "",
    });
  });
});

describe("providerLabel", () => {
  it("uses the catalog label, falls back to the custom label, then the raw id", () => {
    expect(providerLabel("deepseek")).toBe("DeepSeek");
    expect(providerLabel("custom")).toBe("自定义端点");
    expect(providerLabel("removed-vendor")).toBe("removed-vendor");
  });
});

describe("providerTargetOf", () => {
  it("only saved rows produce a switch target", () => {
    expect(providerTargetOf({ kind: "current", ...deepseek })).toBeUndefined();
    expect(providerTargetOf({ kind: "add" })).toBeUndefined();
    expect(providerTargetOf({ kind: "saved", ...qwen })).toEqual({
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });
  });
});
