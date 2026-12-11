import { describe, expect, it } from "vitest";
import {
  ASR_PROTOCOLS,
  ASR_PROVIDER_CATALOG,
  findAsrProviderPreset,
  isAsrProviderId,
} from "../../src/asr";

describe("asr provider catalog", () => {
  it("has a valid id and https key page for every entry", () => {
    const ids = ASR_PROVIDER_CATALOG.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of ASR_PROVIDER_CATALOG) {
      expect(isAsrProviderId(preset.id)).toBe(true);
      expect(preset.label).not.toBe("");
      expect(preset.baseUrl).toMatch(/^https:\/\//);
      // 设置页要靠 apiKeyUrl 直接把用户送到厂商控制台，不给「自己搜」的负担。
      expect(preset.apiKeyUrl).toMatch(/^https:\/\//);
      expect(preset.model).not.toBe("");
    }
  });

  it("covers every protocol with a known catalog entry", () => {
    for (const protocol of ASR_PROTOCOLS) {
      expect(ASR_PROVIDER_CATALOG.some((preset) => preset.protocol === protocol)).toBe(true);
    }
  });

  it("looks presets up by catalog id without guessing", () => {
    expect(findAsrProviderPreset("mimo")?.apiKeyUrl).toMatch(/^https:\/\//);
    expect(findAsrProviderPreset("deepseek")?.protocol).toBe("deepseek-asr");
    expect(findAsrProviderPreset("unknown")).toBeUndefined();
  });
});
