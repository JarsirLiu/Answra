import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CHAT_PROVIDER_CATALOG } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { hasProviderIcon } from "../../src/providerIcons";

/**
 * 对话模型供应商覆盖守卫：图标与品牌色都按目录 id 查表，未命中时静默回退
 * 通用图标 / `--icon`，新增供应商漏配不会报错。这里从目录派生，缺一家就红。
 */

const sourceRoot = resolve(process.cwd(), "src");

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("chat provider catalog coverage", () => {
  const settingsCss = stripComments(
    readFileSync(join(sourceRoot, "components", "panels", "SettingsPanel.css"), "utf8"),
  );

  it("maps every catalog provider to a brand icon", () => {
    for (const preset of CHAT_PROVIDER_CATALOG) {
      expect(hasProviderIcon(preset.id), preset.id).toBe(true);
    }
    expect(hasProviderIcon("not-in-catalog")).toBe(false);
  });

  it("gives every catalog provider a vendor icon color rule", () => {
    for (const preset of CHAT_PROVIDER_CATALOG) {
      const rule = settingsCss.match(
        new RegExp(`\\[data-vendor-icon="${preset.id}"\\][^{}]*\\{([^}]*)\\}`),
      )?.[1];
      expect(rule, preset.id).toBeDefined();
      expect(rule, preset.id).toMatch(/color:\s*var\(--(?:brand-[\w-]+|ink)\)/);
    }
  });
});
