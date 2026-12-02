#!/usr/bin/env node
/**
 * 测试用 stdio MCP server：只实现 initialize / tools/list / tools/call。
 * 通过环境变量切换故障模式，避免测试里再写一套进程管理。
 */
import process from "node:process";

const hangOnTool = process.env.FAKE_MCP_HANG === "1";
const exitOnTool = process.env.FAKE_MCP_EXIT === "1";

const tools = [
  {
    name: "echo",
    description: "回显输入",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "fail",
    description: "总是失败",
    inputSchema: { type: "object" },
  },
];

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const newline = buffer.indexOf("\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line.length > 0) handle(JSON.parse(line));
  }
});

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message) {
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fake-stdio", version: "1.0.0" },
      },
    });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "tools/list") {
    if (message.params?.cursor === "page-2") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: [
            {
              name: "third",
              description: "第二页工具",
              inputSchema: { type: "object" },
            },
          ],
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { tools, nextCursor: "page-2" },
    });
    return;
  }
  if (message.method === "tools/call") {
    if (exitOnTool) process.exit(1);
    if (hangOnTool) return;
    if (message.params?.name === "fail") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: "boom" }], isError: true },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: `echo:${message.params?.arguments?.text ?? ""}` }],
      },
    });
    return;
  }
  send({
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32601, message: "not implemented" },
  });
}
