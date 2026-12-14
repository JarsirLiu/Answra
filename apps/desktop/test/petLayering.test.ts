import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PET_DIR = join(import.meta.dirname, "..", "src", "main", "pet");

/** 主进程的纯规则文件必须能脱离 Electron 单测，也不得依赖 renderer 包。 */
const PURE = ["actorRegistry.ts", "petActionRouter.ts"];

describe("pet main layering", () => {
  it("keeps pure pet modules free of Electron and renderer imports", () => {
    for (const file of PURE) {
      const text = readFileSync(join(PET_DIR, file), "utf8");
      expect(text, file).not.toMatch(/from\s+"electron"/);
      expect(text, file).not.toMatch(/from\s+"@answra\/ui"/);
    }
  });
});
