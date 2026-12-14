import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPetStateStore } from "../src/main/pet/petStateStore";

const dirs: string[] = [];

function statePath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "answra-pet-"));
  dirs.push(dir);
  return path.join(dir, "pet", "state.json");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("pet state store", () => {
  it("defaults to disabled when the file is missing or corrupt", () => {
    const file = statePath();
    expect(createPetStateStore(() => file).read()).toEqual({ enabled: false });

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{broken", "utf8");
    expect(createPetStateStore(() => file).read()).toEqual({ enabled: false });
  });

  it("persists the enabled flag and window position without touching transcript data", () => {
    const file = statePath();
    const store = createPetStateStore(() => file);
    store.writeEnabled(true);
    store.writePosition({ x: 120, y: 340 });

    const persisted = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(persisted).toEqual({ enabled: true, position: { x: 120, y: 340 } });
    expect(createPetStateStore(() => file).read()).toEqual({
      enabled: true,
      position: { x: 120, y: 340 },
    });
  });

  it("rejects non-integer positions and keeps the previous value", () => {
    const file = statePath();
    const store = createPetStateStore(() => file);
    store.writePosition({ x: 10, y: 20 });
    store.writePosition({ x: 1.5, y: 20 });

    expect(store.read().position).toEqual({ x: 10, y: 20 });
  });
});
