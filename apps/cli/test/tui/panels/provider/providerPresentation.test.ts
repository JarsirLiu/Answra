import { describe, expect, it } from "vitest";
import {
  providerAddTargetOf,
  providerIsCustom,
  providerLabel,
  providerPickerRows,
  providerTargetOf,
} from "../../../../src/tui/panels/provider/providerPresentation";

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
  it("lists every catalog vendor even when only one is configured", () => {
    const rows = providerPickerRows({ current: deepseek, saved: [], canEditKeys: true });

    expect(rows.map((row) => row.providerId)).toEqual([
      "deepseek",
      "nvidia",
      "openai",
      "qwen",
      "zhipu",
      "moonshot",
      "minimax",
      "mimo",
      "opencode",
      "custom",
    ]);
    expect(rows[0]).toMatchObject({ kind: "current", model: "deepseek-chat" });
    expect(rows.filter((row) => row.kind === "available")).toHaveLength(9);
  });

  it("orders current first, saved next, then unconfigured vendors without duplicates", () => {
    const rows = providerPickerRows({ current: deepseek, saved: [qwen], canEditKeys: true });

    expect(rows.map((row) => `${row.kind}:${row.providerId}`)).toEqual([
      "current:deepseek",
      "saved:qwen",
      "available:nvidia",
      "available:openai",
      "available:zhipu",
      "available:moonshot",
      "available:minimax",
      "available:mimo",
      "available:opencode",
      "available:custom",
    ]);
  });

  it("does not offer the custom entry twice when a custom endpoint is configured", () => {
    const custom = {
      providerId: "custom",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "local-model",
    };

    const rows = providerPickerRows({ current: custom, saved: [], canEditKeys: true });

    expect(rows.filter((row) => row.providerId === "custom")).toHaveLength(1);
  });

  it("maps known key state onto every row", () => {
    const rows = providerPickerRows({
      current: deepseek,
      saved: [qwen],
      keyed: ["deepseek"],
      canEditKeys: true,
    });

    expect(rows.find((row) => row.providerId === "deepseek")?.hasKey).toBe(true);
    expect(rows.find((row) => row.providerId === "qwen")?.hasKey).toBe(false);
    expect(rows.find((row) => row.providerId === "nvidia")?.hasKey).toBe(false);
  });

  it("leaves key state unknown when the target cannot report it", () => {
    const rows = providerPickerRows({ current: deepseek, saved: [], canEditKeys: false });

    expect(rows.every((row) => row.hasKey === undefined)).toBe(true);
  });
});

describe("providerLabel", () => {
  it("uses the catalog label, falls back to the custom label, then the raw id", () => {
    expect(providerLabel("deepseek")).toBe("DeepSeek");
    expect(providerLabel("custom")).toBe("自定义端点");
    expect(providerLabel("removed-vendor")).toBe("removed-vendor");
  });
});

describe("provider row targets", () => {
  it("only saved rows produce a switch target", () => {
    expect(providerTargetOf({ kind: "current", ...deepseek })).toBeUndefined();
    expect(
      providerTargetOf({ kind: "available", providerId: "nvidia", baseUrl: "" }),
    ).toBeUndefined();
    expect(providerTargetOf({ kind: "saved", ...qwen })).toEqual({
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });
  });

  it("only available rows produce an add target", () => {
    expect(providerAddTargetOf({ kind: "current", ...deepseek })).toBeUndefined();
    expect(providerAddTargetOf({ kind: "saved", ...qwen })).toBeUndefined();
    expect(providerAddTargetOf({ kind: "available", providerId: "nvidia", baseUrl: "" })).toBe(
      "nvidia",
    );
  });

  it("recognizes the custom vendor id", () => {
    expect(providerIsCustom("custom")).toBe(true);
    expect(providerIsCustom("deepseek")).toBe(false);
  });
});
