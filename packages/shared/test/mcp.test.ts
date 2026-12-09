import { describe, expect, it } from "vitest";
import { mergeMcpServers, parseMcpDocument, resolveMcpServers } from "../src/schema/mcp";

/** 避免在测试源码里出现会被 lint 当作模板占位符的字面量。 */
function envRef(name: string): string {
  return ["$", "{env:", name, "}"].join("");
}

function document(servers: Record<string, unknown>): unknown {
  return { version: 1, servers };
}

describe("parseMcpDocument", () => {
  it("uses the server name as id and parses stdio and http transports", () => {
    const parsed = parseMcpDocument(
      document({
        files: {
          enabled: true,
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "D:/work"],
          env: { TOKEN: envRef("MCP_TOKEN") },
        },
        remote: {
          enabled: false,
          label: "Remote",
          transport: "http",
          url: "https://mcp.example.test/mcp",
          headers: { Authorization: envRef("MCP_AUTH") },
        },
      }),
    );

    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.removed).toEqual([]);
    expect(parsed.disabled).toEqual([]);
    expect(parsed.servers).toEqual([
      {
        id: "files",
        enabled: true,
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "D:/work"],
        env: { TOKEN: envRef("MCP_TOKEN") },
      },
      {
        id: "remote",
        enabled: false,
        label: "Remote",
        transport: "http",
        url: "https://mcp.example.test/mcp",
        headers: { Authorization: envRef("MCP_AUTH") },
      },
    ]);
  });

  it("keeps valid servers and reports invalid entries instead of failing the file", () => {
    const parsed = parseMcpDocument({
      version: 1,
      servers: {
        good: { enabled: true, transport: "stdio", command: "node" },
        "Bad Name": { enabled: true, transport: "stdio", command: "node" },
        duplicated: { id: "other", enabled: true, transport: "stdio", command: "node" },
        secret: {
          enabled: true,
          transport: "stdio",
          command: "node",
          env: { TOKEN: "plain-secret" },
        },
        extra: { enabled: true, transport: "stdio", command: "node", cwd: "/tmp", nope: 1 },
        ftp: { enabled: true, transport: "http", url: "ftp://example.test/mcp" },
      },
    });

    expect(parsed.servers.map((server) => server.id)).toEqual(["good"]);
    expect(parsed.diagnostics.map((entry) => entry.path)).toEqual([
      "servers.Bad Name",
      "servers.duplicated",
      "servers.secret",
      "servers.extra",
      "servers.ftp",
    ]);
  });

  it("accepts LAN, localhost and IPv6 http endpoints", () => {
    const parsed = parseMcpDocument(
      document({
        lan: { enabled: true, transport: "http", url: "http://10.76.13.161:4041/mcp" },
        local: { enabled: true, transport: "http", url: "http://localhost:4041/mcp" },
        ipv6: { enabled: true, transport: "http", url: "http://[::1]:8080/mcp" },
        domain: { enabled: true, transport: "http", url: "https://mcp.example.test/mcp" },
      }),
    );

    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.servers.map((server) => server.id)).toEqual(["lan", "local", "ipv6", "domain"]);
  });

  it("rejects non-http and unparseable urls", () => {
    const parsed = parseMcpDocument(
      document({
        plain: { enabled: true, transport: "http", url: "mcp.example.test/mcp" },
        bad: { enabled: true, transport: "http", url: "http://" },
      }),
    );

    expect(parsed.servers).toEqual([]);
    expect(parsed.diagnostics.map((entry) => entry.path)).toEqual(["servers.plain", "servers.bad"]);
  });

  it("treats null as removal for project overlays", () => {
    const parsed = parseMcpDocument(
      document({ files: { enabled: true, transport: "stdio", command: "node" }, gone: null }),
    );

    expect(parsed.servers.map((server) => server.id)).toEqual(["files"]);
    expect(parsed.removed).toEqual(["gone"]);
  });

  it("parses the project disabled list and ignores invalid names", () => {
    const parsed = parseMcpDocument({
      version: 1,
      servers: {},
      disabled: ["files", "files", "Bad Name", 3],
    });

    expect(parsed.disabled).toEqual(["files"]);
    expect(parsed.diagnostics.map((entry) => entry.path)).toEqual(["disabled.2", "disabled.3"]);
    expect(() => parseMcpDocument({ version: 1, servers: {}, disabled: "files" })).toThrow(
      /disabled/,
    );
  });

  it("rejects structural problems instead of guessing", () => {
    expect(() => parseMcpDocument([])).toThrow(/对象/);
    expect(() => parseMcpDocument({ version: 2, servers: {} })).toThrow(/版本/);
    expect(() => parseMcpDocument({ version: 1 })).toThrow(/servers/);
  });
});

describe("mergeMcpServers", () => {
  const base = parseMcpDocument(
    document({
      files: { enabled: true, transport: "stdio", command: "base-files" },
      remote: { enabled: true, transport: "http", url: "https://base.test/mcp" },
    }),
  ).servers;

  it("overrides by id and removes entries marked null", () => {
    const overlay = parseMcpDocument(
      document({
        files: { enabled: false, transport: "stdio", command: "project-files" },
        remote: null,
        added: { enabled: true, transport: "stdio", command: "added" },
      }),
    );

    const merged = mergeMcpServers(base, overlay);
    expect(merged.map((server) => server.id)).toEqual(["files", "added"]);
    expect(merged[0]).toMatchObject({ command: "project-files", enabled: false });
  });

  it("returns base order untouched when there is no overlay", () => {
    const merged = mergeMcpServers(base, { servers: [], removed: [] });
    expect(merged).toEqual(base);
  });
});

describe("resolveMcpServers", () => {
  const servers = parseMcpDocument(
    document({
      ready: {
        enabled: true,
        transport: "stdio",
        command: "node",
        env: { TOKEN: envRef("MCP_TOKEN") },
      },
      missing: {
        enabled: true,
        transport: "http",
        url: "https://mcp.example.test/mcp",
        headers: { Authorization: envRef("MISSING_TOKEN") },
      },
      disabled: { enabled: false, transport: "stdio", command: "node" },
    }),
  ).servers;

  it("resolves env references and skips servers that cannot start", () => {
    const resolved = resolveMcpServers(servers, { MCP_TOKEN: "secret-value" });

    expect(resolved.servers).toHaveLength(1);
    expect(resolved.servers[0]).toMatchObject({ id: "ready", env: { TOKEN: "secret-value" } });
    expect(resolved.disabled).toEqual([
      { id: "missing", reason: "缺少环境变量：MISSING_TOKEN", kind: "missing-env" },
      { id: "disabled", reason: "配置中已禁用（enabled=false）", kind: "disabled" },
    ]);
  });

  it("skips servers disabled for the current project without touching their config", () => {
    const resolved = resolveMcpServers(servers, { MCP_TOKEN: "secret-value" }, new Set(["ready"]));

    expect(resolved.servers).toEqual([]);
    expect(resolved.disabled[0]).toEqual({
      id: "ready",
      reason: "已在本项目禁用（/mcp 可开启）",
      kind: "disabled",
    });
  });
});
