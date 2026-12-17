import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const PET_ROOT = join(SRC, "pet");
const SESSION_ROOT = join(SRC, "session");

function collectFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

function importsOf(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(/from\s+"([^"]+)"/g)].map(
    (match) => match[1] ?? "",
  );
}

function violationsIn(root: string, patterns: readonly RegExp[]): string[] {
  return collectFiles(root).flatMap((file) =>
    importsOf(file)
      .filter((specifier) => patterns.some((pattern) => pattern.test(specifier)))
      .map((specifier) => `${relative(root, file)} -> ${specifier}`),
  );
}

describe("pet domain boundaries", () => {
  it("does not import the composition root, panel internals or occupancy storage", () => {
    expect(
      violationsIn(PET_ROOT, [
        /(?:^|\/)app\//,
        /(?:^|\/)components\//,
        /(?:^|\/)session\/actorCatalog/,
      ]),
    ).toEqual([]);
  });

  it("keeps neutral fact layers free of pet imports", () => {
    expect(violationsIn(SESSION_ROOT, [/(?:^|\/)pet\//])).toEqual([]);
  });

  it("keeps session facts independent of desktop hosts and Electron", () => {
    expect(violationsIn(SESSION_ROOT, [/(?:^|\/)apps\//, /^electron(?:\/.*)?$/])).toEqual([]);
  });
});
