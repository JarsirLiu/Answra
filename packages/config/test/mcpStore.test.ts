import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateDisabledMcpServers } from "../src/mcpStore";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "answra-mcp-store-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8"));
}

describe("updateDisabledMcpServers", () => {
  it("creates a minimal project file when it does not exist", async () => {
    const file = path.join(dir, "repo", ".answra", "mcp.json");

    const next = await updateDisabledMcpServers(file, (current) => [...current, "files"]);

    expect(next).toEqual(["files"]);
    expect(await readJson(file)).toEqual({ version: 1, servers: {}, disabled: ["files"] });
  });

  it("preserves servers and unknown fields while replacing the disabled list", async () => {
    const file = path.join(dir, "mcp.json");
    await writeFile(
      file,
      `${JSON.stringify(
        {
          version: 1,
          servers: { files: { enabled: true, transport: "stdio", command: "node" } },
          disabled: ["old"],
          note: "keep me",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    await updateDisabledMcpServers(file, () => ["files"]);

    expect(await readJson(file)).toEqual({
      version: 1,
      servers: { files: { enabled: true, transport: "stdio", command: "node" } },
      disabled: ["files"],
      note: "keep me",
    });
  });

  it("removes the field when nothing is disabled", async () => {
    const file = path.join(dir, "mcp.json");
    await writeFile(
      file,
      `${JSON.stringify({ version: 1, servers: {}, disabled: ["files"] }, null, 2)}\n`,
      "utf8",
    );

    await updateDisabledMcpServers(file, () => []);

    expect(await readJson(file)).toEqual({ version: 1, servers: {} });
  });

  it("refuses to overwrite a broken file", async () => {
    const file = path.join(dir, "mcp.json");
    await writeFile(file, "{ not json", "utf8");

    await expect(updateDisabledMcpServers(file, () => ["files"])).rejects.toThrow(/JSON/);
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });
});
