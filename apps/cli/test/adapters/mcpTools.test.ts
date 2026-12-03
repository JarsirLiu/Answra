import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { McpCatalogClient } from "@answra/agent/composition";
import type { McpServerDefinition } from "@answra/shared/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCliMcpRuntime } from "../../src/adapters/mcpTools";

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
function runtime(options: {
  statuses?: string[];
  connected?: McpServerDefinition[];
  clients?: ReturnType<typeof fakeClient>[];
  globalPath?: string;
  failIds?: readonly string[];
}) {
  const statuses = options.statuses;
  return createCliMcpRuntime({
    environment: { MCP_TOKEN: "secret-value" },
    globalConfigPath: options.globalPath ?? path.join(dir, "missing.json"),
    projectConfigPath: async (root) => path.join(root, ".answra", "mcp.json"),
    ...(statuses === undefined ? {} : { onStatus: (line) => statuses.push(line) }),
    connect: async (server) => {
      if (options.failIds?.includes(server.id) === true) throw new Error("spawn failed");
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

const OTHER_SERVER = { enabled: true, transport: "stdio", command: "other" };

describe("createCliMcpRuntime", () => {
  it("returns no tools when neither layer exists", async () => {
    const loaded = await runtime({}).load(path.join(dir, "repo"));
    expect(loaded).toEqual([]);
  });

  it("loads the global file and resolves environment references", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const connected: McpServerDefinition[] = [];
    const statuses: string[] = [];

    const loaded = await runtime({ globalPath, connected, statuses }).load(path.join(dir, "repo"));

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
      servers: { files: FILE_SERVER, legacy: OTHER_SERVER },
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

    const loaded = await runtime({ globalPath, connected }).load(root);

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

    const loaded = await runtime({ globalPath, statuses, connected }).load(path.join(dir, "repo"));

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

    const loaded = await runtime({ globalPath, statuses }).load(root);

    expect(loaded.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(statuses.some((line) => line.includes("读取 MCP 配置失败"))).toBe(true);
  });

  it("connects once per workspace and closes every client on dispose", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const connected: McpServerDefinition[] = [];
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = runtime({ globalPath, connected, clients });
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

  it("keeps connections when the files did not change", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const connected: McpServerDefinition[] = [];
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = runtime({ globalPath, connected, clients });
    const root = path.join(dir, "repo");

    await manager.load(root);
    const result = await manager.refresh(root);

    expect(result.changed).toBe(false);
    expect(result.entries.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(connected).toHaveLength(1);
    expect(clients[0]?.closed()).toBe(false);
    await manager.dispose();
  });

  it("reconnects only the changed server and keeps the untouched one", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, {
      version: 1,
      servers: { files: FILE_SERVER, other: OTHER_SERVER },
    });
    const connected: McpServerDefinition[] = [];
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = runtime({ globalPath, connected, clients });
    const root = path.join(dir, "repo");

    await manager.load(root);
    await writeJson(globalPath, {
      version: 1,
      servers: { files: { ...FILE_SERVER, command: "node-2" }, other: OTHER_SERVER },
    });
    const result = await manager.refresh(root);

    expect(result.changed).toBe(true);
    expect(connected.map((server) => `${server.id}:${server.command}`)).toEqual([
      "files:node",
      "other:other",
      "files:node-2",
    ]);
    expect(clients[0]?.closed()).toBe(true);
    expect(clients[1]?.closed()).toBe(false);
    expect(result.entries.map((entry) => entry.id)).toEqual(["mcp:files:read", "mcp:other:read"]);
    await manager.dispose();
  });

  it("drops removed servers and closes their connections", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, {
      version: 1,
      servers: { files: FILE_SERVER, other: OTHER_SERVER },
    });
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = runtime({ globalPath, clients });
    const root = path.join(dir, "repo");

    await manager.load(root);
    await writeJson(globalPath, { version: 1, servers: { other: OTHER_SERVER } });
    const result = await manager.refresh(root);

    expect(result.changed).toBe(true);
    expect(result.entries.map((entry) => entry.id)).toEqual(["mcp:other:read"]);
    expect(clients[0]?.closed()).toBe(true);
    expect(clients[1]?.closed()).toBe(false);

    await writeJson(globalPath, { version: 1, servers: {} });
    const empty = await manager.refresh(root);
    expect(empty.entries).toEqual([]);
    expect(clients[1]?.closed()).toBe(true);
    await manager.dispose();
  });

  it("keeps the previous connections when a reload cannot read the file", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = runtime({ globalPath, clients });
    const root = path.join(dir, "repo");

    await manager.load(root);
    await writeFile(globalPath, "{ not json", "utf8");
    const result = await manager.refresh(root);

    expect(result.changed).toBe(false);
    expect(result.entries.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(result.diagnostics.some((line) => line.includes("读取 MCP 配置失败"))).toBe(true);
    expect(clients[0]?.closed()).toBe(false);

    const repeated = await manager.refresh(root);
    expect(repeated.diagnostics).toEqual([]);
    await manager.dispose();
  });

  it("keeps failed servers visible in diagnostics after loading", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, {
      version: 1,
      servers: { files: FILE_SERVER, broken: OTHER_SERVER },
    });
    const statuses: string[] = [];
    const connected: McpServerDefinition[] = [];

    const loaded = await runtime({
      globalPath,
      statuses,
      connected,
      failIds: ["broken"],
    }).load(path.join(dir, "repo"));

    expect(loaded.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(statuses.some((line) => line.includes("broken") && line.includes("spawn failed"))).toBe(
      true,
    );
  });

  it("builds a panel snapshot with source, tools, endpoints and project disabled state", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const root = path.join(dir, "repo");
    await writeJson(path.join(root, ".answra", "mcp.json"), {
      version: 1,
      servers: {
        web: { enabled: true, transport: "http", url: "https://mcp.example.test/mcp?token=secret" },
      },
      disabled: ["files"],
    });
    const manager = runtime({ globalPath });
    await manager.load(root);

    const snapshot = await manager.snapshot(root);

    expect(snapshot.diagnostics).toEqual([]);
    expect(snapshot.servers).toEqual([
      {
        id: "files",
        source: "global",
        enabled: true,
        toggleable: true,
        status: "disabled",
        reason: "已在本项目禁用（/mcp 可开启）",
        toolCount: 0,
        toolNames: [],
        endpoint: { kind: "stdio", command: "node", args: [] },
        configPath: globalPath,
      },
      {
        id: "web",
        source: "project",
        enabled: true,
        toggleable: true,
        status: "connected",
        toolCount: 1,
        toolNames: ["read"],
        endpoint: { kind: "http", origin: "https://mcp.example.test" },
        configPath: path.join(root, ".answra", "mcp.json"),
      },
    ]);
    await manager.dispose();
  });

  it("toggles only the project disabled list and reconnects on enable", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    const root = path.join(dir, "repo");
    const connected: McpServerDefinition[] = [];
    const clients: ReturnType<typeof fakeClient>[] = [];
    const manager = runtime({ globalPath, connected, clients });
    await manager.load(root);

    const disabled = await manager.setEnabled(root, "files", false);
    expect(disabled.entries).toEqual([]);
    expect(disabled.snapshot.servers[0]).toMatchObject({ status: "disabled", toggleable: true });
    expect(clients[0]?.closed()).toBe(true);
    const project = JSON.parse(await readFile(path.join(root, ".answra", "mcp.json"), "utf8"));
    expect(project).toEqual({ version: 1, servers: {}, disabled: ["files"] });

    const enabled = await manager.setEnabled(root, "files", true);
    expect(enabled.entries.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(enabled.snapshot.servers[0]).toMatchObject({ status: "connected" });
    await manager.dispose();
  });

  it("refuses to enable a server disabled by its own config", async () => {
    const root = path.join(dir, "repo");
    await writeJson(path.join(root, ".answra", "mcp.json"), {
      version: 1,
      servers: { files: { ...FILE_SERVER, enabled: false } },
    });
    const manager = runtime({});
    await manager.load(root);

    const snapshot = await manager.snapshot(root);
    expect(snapshot.servers[0]).toMatchObject({
      status: "disabled",
      toggleable: false,
      reason: "配置中已禁用（enabled=false）",
    });
    await expect(manager.setEnabled(root, "files", true)).rejects.toThrow(/配置中禁用/);
    await manager.dispose();
  });

  it("reconnects a failed server and refreshes the tool entries", async () => {
    const globalPath = path.join(dir, "mcp.json");
    await writeJson(globalPath, { version: 1, servers: { files: FILE_SERVER } });
    let attempts = 0;
    const manager = createCliMcpRuntime({
      environment: { MCP_TOKEN: "secret-value" },
      globalConfigPath: globalPath,
      projectConfigPath: async (root) => path.join(root, ".answra", "mcp.json"),
      connect: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("spawn failed");
        return fakeClient();
      },
    });
    const root = path.join(dir, "repo");
    await manager.load(root);
    expect((await manager.snapshot(root)).servers[0]).toMatchObject({ status: "failed" });

    const result = await manager.reconnect(root, "files");

    expect(result.entries.map((entry) => entry.id)).toEqual(["mcp:files:read"]);
    expect(result.snapshot.servers[0]).toMatchObject({ status: "connected", toolCount: 1 });
    expect(result.diagnostics).toEqual([]);
    await manager.dispose();
  });
});
