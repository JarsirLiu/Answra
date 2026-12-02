import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectMcpConfigPath, readMcpConfig } from "../../src/mcpStore";
import { parseClientConfig } from "../../src/store";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "answra-mcp-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(filePath: string, content: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(
    filePath,
    typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
    "utf8",
  );
}

describe("readMcpConfig", () => {
  it("returns null when the file does not exist", async () => {
    await expect(readMcpConfig(path.join(dir, "mcp.json"))).resolves.toBeNull();
  });

  it("parses a document and keeps per-entry diagnostics", async () => {
    const file = path.join(dir, "mcp.json");
    await write(file, {
      version: 1,
      servers: {
        files: { enabled: true, transport: "stdio", command: "node" },
        broken: { enabled: true, transport: "http", url: "ftp://example.test/mcp" },
      },
    });

    const parsed = await readMcpConfig(file);
    expect(parsed?.servers.map((server) => server.id)).toEqual(["files"]);
    expect(parsed?.diagnostics).toHaveLength(1);
    expect(parsed?.diagnostics[0]?.path).toBe("servers.broken");
  });

  it("fails loudly on broken JSON and unsupported versions", async () => {
    const broken = path.join(dir, "mcp.json");
    await write(broken, "{ not json");
    await expect(readMcpConfig(broken)).rejects.toThrow(/不是合法 JSON/);

    const versioned = path.join(dir, "v2.json");
    await write(versioned, { version: 2, servers: {} });
    await expect(readMcpConfig(versioned)).rejects.toThrow(/版本/);
  });

  it("does not leak mcp problems into model config parsing", () => {
    // 旧 config.json 可能带着 mcp 段；模型配置必须照旧可读，MCP 段被忽略。
    const config = parseClientConfig({
      version: 1,
      model: { source: "cloud", local: { baseUrl: "", chatModel: "" } },
      mcp: { servers: { broken: { transport: "nope" } } },
    });

    expect(config.model.local).toEqual({ baseUrl: "", chatModel: "" });
    expect(config).not.toHaveProperty("mcp");
  });
});

describe("projectMcpConfigPath", () => {
  it("places the project file under .answra at the project root", () => {
    const root = path.join(dir, "repo");
    expect(projectMcpConfigPath(root)).toBe(path.join(root, ".answra", "mcp.json"));
  });
});
