import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { McpClient, McpError, McpStdioTransport } from "../src";

const SERVER_PATH = fileURLToPath(new URL("./fixtures/fakeStdioServer.mjs", import.meta.url));

function createClient(
  options: { readonly env?: Record<string, string>; readonly requestTimeoutMs?: number } = {},
): Promise<McpClient> {
  return McpClient.connect({
    transport: new McpStdioTransport({
      command: process.execPath,
      args: [SERVER_PATH],
      ...(options.env === undefined ? {} : { env: options.env }),
    }),
    ...(options.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeoutMs }),
  });
}

describe("McpClient over stdio", () => {
  it("initializes, pages through tools/list and calls a tool", async () => {
    const client = await createClient();
    try {
      expect(client.serverInfo.name).toBe("fake-stdio");
      const list = await client.listTools();
      expect(list.tools.map((tool) => tool.name)).toEqual(["echo", "fail", "third"]);
      expect(list.tools[0]?.annotations?.readOnlyHint).toBe(true);

      const result = await client.callTool("echo", { text: "hi" });
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: "text", text: "echo:hi" }]);
    } finally {
      await client.close();
    }
  });

  it("surfaces isError results without throwing", async () => {
    const client = await createClient();
    try {
      const result = await client.callTool("fail", {});
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: "boom" }]);
    } finally {
      await client.close();
    }
  });

  it("rejects the pending request when the server exits", async () => {
    const client = await createClient({ env: { FAKE_MCP_EXIT: "1" } });
    try {
      await expect(client.callTool("echo", { text: "hi" })).rejects.toMatchObject({
        code: "transport",
      });
    } finally {
      await client.close();
    }
  });

  it("rejects with a timeout when the server never answers", async () => {
    const client = await createClient({ env: { FAKE_MCP_HANG: "1" }, requestTimeoutMs: 100 });
    try {
      await expect(client.callTool("echo", { text: "hi" })).rejects.toMatchObject({
        code: "timeout",
      });
    } finally {
      await client.close();
    }
  });

  it("refuses to send after close", async () => {
    const client = await createClient();
    await client.close();
    await expect(client.callTool("echo", {})).rejects.toBeInstanceOf(McpError);
  });
});
