/** MCP 类命令：`/mcp` 打开面板；带参数时直接重连或启停，不进入面板。 */
import type { TuiMcpDeps } from "../ports";

const MCP_NOTICE_KEY = "mcp";
const USAGE = "用法：/mcp [reconnect <name|all> | enable <name> | disable <name>]";

export async function handleMcp(args: readonly string[], deps: TuiMcpDeps): Promise<void> {
  const [action, name, ...rest] = args;
  if (action === undefined) {
    deps.openPanel("mcp");
    return;
  }
  if (action !== "reconnect" && action !== "enable" && action !== "disable") {
    throw new Error(USAGE);
  }
  if (name === undefined || rest.length > 0) throw new Error(USAGE);
  if (action !== "reconnect" && name === "all") {
    throw new Error(`/mcp ${action} 只接受单个 server 名`);
  }
  if (deps.mcp === undefined) throw new Error("当前环境未启用 MCP");

  if (action === "reconnect") {
    await deps.mcp.reconnect(name);
    deps.store.notify({ key: MCP_NOTICE_KEY, text: `已重连 MCP server：${name}`, tone: "success" });
    return;
  }
  const enabled = action === "enable";
  await deps.mcp.setEnabled(name, enabled);
  deps.store.notify({
    key: MCP_NOTICE_KEY,
    text: `已${enabled ? "启用" : "禁用"} MCP server：${name}`,
    tone: "success",
  });
}
