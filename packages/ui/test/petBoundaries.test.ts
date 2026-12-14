import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const PET_ROOT = join(import.meta.dirname, "..", "src", "pet");

function collectFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

/** 桌宠是消费既有事实的叶子域：它不能反向依赖组合根或任何面板的内部形态。 */
const FORBIDDEN = [/(?:^|\/)app\//, /(?:^|\/)components\//];

describe("pet domain boundaries", () => {
  it("does not import the composition root or panel internals", () => {
    const violations: string[] = [];
    for (const file of collectFiles(PET_ROOT)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/from\s+"([^"]+)"/g)) {
        const specifier = match[1] ?? "";
        if (FORBIDDEN.some((pattern) => pattern.test(specifier))) {
          violations.push(`${relative(PET_ROOT, file)} -> ${specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
