import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { McpClient, McpStreamableHttpTransport } from "../src";

interface RecordedRequest {
  readonly method: string | undefined;
  readonly sessionId: string | undefined;
  readonly protocolVersion: string | undefined;
}

const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("McpClient over Streamable HTTP", () => {
  it("initializes, keeps the session header and consumes SSE responses", async () => {
    const recorded: RecordedRequest[] = [];
    let deletes = 0;
    const baseUrl = await startServer((request, response, body) => {
      recorded.push({
        method: request.method,
        sessionId: header(request, "mcp-session-id"),
        protocolVersion: header(request, "mcp-protocol-version"),
      });
      if (request.method === "DELETE") {
        deletes += 1;
        response.writeHead(204).end();
        return;
      }
      const message = JSON.parse(body) as {
        id: number;
        method: string;
        params?: { cursor?: string };
      };
      if (message.method === "initialize") {
        response.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "session-1",
        });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "fake-http", version: "1.0.0" },
            },
          }),
        );
        return;
      }
      if (message.method === "notifications/initialized") {
        response.writeHead(202).end();
        return;
      }
      if (message.method === "tools/list") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [
                {
                  name: "echo",
                  inputSchema: { type: "object" },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          })}\n\n`,
        );
        response.end();
        return;
      }
      if (message.method === "tools/call") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: "ok" }] },
          }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "not implemented" },
        }),
      );
    });

    const client = await McpClient.connect({
      transport: new McpStreamableHttpTransport({ url: `${baseUrl}/mcp` }),
    });
    try {
      expect(client.serverInfo.name).toBe("fake-http");
      const list = await client.listTools();
      expect(list.tools.map((tool) => tool.name)).toEqual(["echo"]);
      const result = await client.callTool("echo", { text: "hi" });
      expect(result.content).toEqual([{ type: "text", text: "ok" }]);
    } finally {
      await client.close();
    }

    expect(deletes).toBe(1);
    const listRequest = recorded.find(
      (entry) => entry.method === "POST" && entry.sessionId !== undefined,
    );
    expect(listRequest?.sessionId).toBe("session-1");
    expect(recorded.some((entry) => entry.protocolVersion === "2025-06-18")).toBe(true);
  });

  it("rejects with transport error on a non-2xx response", async () => {
    const baseUrl = await startServer((_request, response) => {
      response.writeHead(500, { "content-type": "text/plain" });
      response.end("boom");
    });
    await expect(
      McpClient.connect({
        transport: new McpStreamableHttpTransport({ url: `${baseUrl}/mcp` }),
      }),
    ).rejects.toMatchObject({ code: "transport" });
  });
});

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse, body: string) => void,
): Promise<string> {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => handler(request, response, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push({
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}
