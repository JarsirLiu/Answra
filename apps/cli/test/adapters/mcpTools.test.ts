import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { McpCatalogClient } from "@answra/agent/composition";
import type { McpServerDefinition } from "@answra/shared/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCliMcpTools } from "../../src/adapters/mcpTools";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "answra-cli-mcp-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function envRef(name: string): string {
  return ["$", "{env:", name, "}"].join("");
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function fakeClient(): McpCatalogClient & { readonly closed: () => boolean } {
  let closed = false;
  return {
    async listTools() {
      return {
        tools: [{ name: "read", inputSchema: { type: "object" as const } }],
        ignored: 0,
      };
    },
    async callTool() {
      return { content: [], isError: false };
    },
    async close() {
      closed = true;
    },
    closed: () => closed,
  };
}

/** 全局与项目都放在临时目录，测试不触碰真实配置。 */
function tools(options: {
  statuses?: string[];
  connected?: McpServerDefinition[];
  clients?: ReturnType<typeof fakeClient>[];
  globalPath?: string;
}) {
  const statuses = options.statuses;
  return createCliMcpTools({
    environment: { MCP_TOKEN: "secret-value" },
    globalConfigPath: options.globalPath ?? path.join(dir, "missing.json"),
    projectConfigPath: async (root) => path.join(root, ".answra", "mcp.json"),
    ...(statuses === undefined ? {} : { onStatus: (line) => statuses.push(line) }),
    connect: async (server) => {
      options.connected?.push(server);
      const client = fakeClient();
      options.clients?.push(client);
      return client;
    },
  });
}

const FILE_SERVER = {
  enabled: true,
  transport: "stdio",
  command: "node",
  env: { TOKEN: envRef("MCP_TOKEN") },
};

describe("createCliMcpTools", () => {
  it("returns no tools when neither layer exists", async () => {
    const loaded = await tools({}).load(path.join(dir, "repo"));
    expect(loaded).toEqual([]);
  });

  it("loads the global file and resolves environment references", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const connected: McpServerDefinition[] = [];
    const statuses: string[] = [];

    const loaded = await tools({ globalPath, connected, statuses }).load(path.join(dir, "repo"));

    expect(loaded.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(connected).toEqual([
      {
        id: "files",
        transport: "stdio",
        command: "node",
        env: { TOKEN: "secret-value" },
      },
    ]);
    expect(statuses).toContain("MCP server files 已连接，提供 1 个工具。");
  });

  it("lets the project file override and remove global servers", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, {
      version: 1,
      servers: { files: FILE_SERVER, legacy: { enabled: true, transport: "stdio", command: "x" } },
    });
    const root = path.join(dir, "repo");
    const projectPath = path.join(root, ".answra", "mcp.json");
    await writeJson(projectPath, {
      version: 1,
      servers: {
        files: { ...FILE_SERVER, command: "project-node" },
        legacy: null,
        extra: { enabled: true, transport: "stdio", command: "extra" },
      },
    });
    const connected: McpServerDefinition[] = [];

    const loaded = await tools({ globalPath, connected }).load(root);

    expect(loaded.map((entry) => entry.id)).toEqual(["mcp:files:read", "mcp:extra:read"]);
    expect(connected.map((server) => [server.id, server.command])).toEqual([
      ["files", "project-node"],
      ["extra", "extra"],
    ]);
  });

  it("reports missing environment references without starting the server", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, {
      version: 1,
      servers: {
        remote: {
          enabled: true,
          transport: "http",
          url: "https://mcp.example.test/mcp",
          headers: { Authorization: envRef("MISSING_TOKEN") },
        },
      },
    });
    const statuses: string[] = [];
    const connected: McpServerDefinition[] = [];

    const loaded = await tools({ globalPath, statuses, connected }).load(path.join(dir, "repo"));

    expect(loaded).toEqual([]);
    expect(connected).toEqual([]);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toContain("remote");
    expect(statuses[0]).toContain("MISSING_TOKEN");
  });

  it("keeps the healthy layer when the other file is broken", async () => {
    const globalPath = path.join(dir, "broken.json");
    await writeFile(globalPath, "{ not json", "utf8");
    const root = path.join(dir, "repo");
    await mkdir(path.join(root, ".answra"), { recursive: true });
    await writeFile(
      path.join(root, ".answra", "mcp.json"),
      `${JSON.stringify({ version: 1, servers: { files: FILE_SERVER } })}\n`,
      "utf8",
    );
    const statuses: string[] = [];

    const loaded = await tools({ globalPath, statuses }).load(root);

    expect(loaded.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(statuses.some((line) => line.includes("读取 MCP 配置失败"))).toBe(true);
  });

  it("connects once per workspace and closes every client on dispose", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const connected: McpServerDefinition[] = [];
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = tools({ globalPath, connected, clients });
    const root = path.join(dir, "repo");

    await manager.load(root);
    await manager.load(root);
    expect(connected).toHaveLength(1);

    await manager.dispose();
    expect(clients.map((client) => client.closed())).toEqual([true]);
    await expect(manager.dispose()).resolves.toBeUndefined();

    await manager.load(root);
    expect(connected).toHaveLength(2);
  });
});
