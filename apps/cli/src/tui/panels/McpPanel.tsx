/** `/mcp` 面板：按来源列出 server 状态与工具，详情里重连或启停；只读展示不触发 Agent。 */
import { Box, Text, useInput, useWindowSize } from "ink";
import { useEffect, useState } from "react";
import type { McpServerStatus, McpServerView, McpSnapshot } from "../../mcp/contracts";
import { PanelFrame } from "../chrome/PanelFrame";
import { POINTER, TUI_THEME } from "../chrome/theme";
import { truncateToWidth } from "../commands/paletteLayout";

const GROUPS: readonly { readonly source: McpServerView["source"]; readonly label: string }[] = [
  { source: "project", label: "Project MCPs" },
  { source: "global", label: "User MCPs" },
];

const STATUS: Readonly<
  Record<McpServerStatus, { readonly mark: string; readonly label: string; readonly color: string }>
> = {
  connected: { mark: "●", label: "connected", color: TUI_THEME.success },
  failed: { mark: "!", label: "failed", color: TUI_THEME.error },
  disabled: { mark: "○", label: "disabled", color: TUI_THEME.inactive },
};

const NAME_COLUMNS = 24;
const MAX_VISIBLE_TOOLS = 20;
const DIAGNOSTIC_LINES = 3;

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: McpSnapshot }
  | { readonly kind: "error"; readonly message: string };

export function McpPanel({
  load,
  reconnect,
  setEnabled,
  close,
}: {
  load(): Promise<McpSnapshot>;
  reconnect(target: string): Promise<McpSnapshot>;
  setEnabled(serverId: string, enabled: boolean): Promise<McpSnapshot>;
  close(): void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selected, setSelected] = useState(0);
  const [detailId, setDetailId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    let alive = true;
    load()
      .then((data) => {
        if (alive) setState({ kind: "ready", data });
      })
      .catch((cause: unknown) => {
        if (alive) setState({ kind: "error", message: messageOf(cause) });
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const { columns } = useWindowSize();
  const servers = state.kind === "ready" ? state.data.servers : [];
  const ordered = GROUPS.flatMap((group) =>
    servers.filter((server) => server.source === group.source),
  );
  const focused = ordered[Math.min(selected, Math.max(0, ordered.length - 1))];
  const detail =
    detailId === undefined ? undefined : servers.find((server) => server.id === detailId);

  const apply = (snapshot: McpSnapshot): void => {
    setState({ kind: "ready", data: snapshot });
    setSelected((index) => Math.max(0, Math.min(index, Math.max(0, snapshot.servers.length - 1))));
  };

  const move = (next: number): void => {
    if (ordered.length === 0) return;
    setSelected(Math.max(0, Math.min(ordered.length - 1, next)));
  };

  const act = async (label: string, run: () => Promise<McpSnapshot>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      apply(await run());
      setNotice(label);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const reconnectServer = (server: McpServerView): void => {
    if (server.status === "disabled") {
      setError(`MCP server ${server.id} 已禁用，先启用再重连`);
      return;
    }
    void act(`已重连：${server.id}`, () => reconnect(server.id));
  };

  const toggleServer = (server: McpServerView): void => {
    if (!server.toggleable) {
      setError(`MCP server ${server.id} 在配置中禁用，请编辑 ${server.configPath}`);
      return;
    }
    const enabled = server.status === "disabled";
    void act(`${enabled ? "已启用" : "已禁用"}：${server.id}`, () =>
      setEnabled(server.id, enabled),
    );
  };

  useInput((input, key) => {
    if (busy) return;
    if (key.escape) {
      if (detail !== undefined) {
        setDetailId(undefined);
      } else {
        close();
      }
      return;
    }
    if (detail !== undefined) {
      if (input === "r") reconnectServer(detail);
      if (input === " ") toggleServer(detail);
      return;
    }
    if (key.upArrow) {
      move(selected - 1);
      return;
    }
    if (key.downArrow) {
      move(selected + 1);
      return;
    }
    if (key.return && focused !== undefined) {
      setDetailId(focused.id);
      return;
    }
    if (focused === undefined) return;
    if (input === "r") reconnectServer(focused);
    if (input === " ") toggleServer(focused);
  });

  if (detail !== undefined) {
    return (
      <PanelFrame
        title={detail.id}
        description={detail.label === undefined ? undefined : detail.label}
        footer="r 重连 · Space 启用/禁用 · Esc 返回"
      >
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <StatusRow
              label="Status"
              value={STATUS[detail.status].label}
              color={STATUS[detail.status].color}
            />
            <StatusRow
              label="Source"
              value={`${detail.source === "project" ? "Project" : "User"} · ${detail.configPath}`}
            />
            <StatusRow label="Transport" value={detail.endpoint.kind} />
            <StatusRow label="Endpoint" value={endpointText(detail)} />
            <StatusRow
              label="Tools"
              value={detail.status === "connected" ? String(detail.toolCount) : "—"}
            />
            {detail.reason === undefined ? null : (
              <Box>
                <Text dimColor>{"Issue".padEnd(10)} </Text>
                <Text color={detail.status === "failed" ? TUI_THEME.error : TUI_THEME.inactive}>
                  {truncateToWidth(detail.reason, columns - 16)}
                </Text>
              </Box>
            )}
          </Box>
          <Box flexDirection="column">
            <Text bold>Tools</Text>
            {detail.toolNames.length === 0 ? (
              <Text dimColor>
                {detail.status === "connected" ? "server 已连接，但没有可用工具。" : "未连接。"}
              </Text>
            ) : (
              detail.toolNames
                .slice(0, MAX_VISIBLE_TOOLS)
                .map((name) => <Text key={name}>{`  ${truncateToWidth(name, columns - 6)}`}</Text>)
            )}
            {detail.toolNames.length > MAX_VISIBLE_TOOLS ? (
              <Text dimColor>{`  …还有 ${detail.toolNames.length - MAX_VISIBLE_TOOLS} 个`}</Text>
            ) : null}
          </Box>
          {notice === undefined ? null : <Text color={TUI_THEME.success}>{notice}</Text>}
          {error === undefined ? null : <Text color={TUI_THEME.error}>{error}</Text>}
        </Box>
      </PanelFrame>
    );
  }

  return (
    <PanelFrame
      title="MCP Servers"
      description="MCP server 状态与工具；启停只作用于当前项目。"
      footer="↑/↓ 选择 · Enter 详情 · r 重连 · Space 启用/禁用 · Esc 关闭"
    >
      <Box flexDirection="column">
        {state.kind === "loading" ? <Text dimColor>正在读取 MCP server…</Text> : null}
        {state.kind === "error" ? <Text color={TUI_THEME.error}>{state.message}</Text> : null}
        {state.kind === "ready" ? (
          <Diagnostics diagnostics={state.data.diagnostics} columns={columns} />
        ) : null}
        {state.kind === "ready" && servers.length === 0 ? (
          <Box flexDirection="column">
            <Text dimColor>没有配置 MCP server。</Text>
            <Text dimColor>项目：.answra/mcp.json；全局：共享配置目录下的 mcp.json。</Text>
          </Box>
        ) : null}
        {GROUPS.map((group) => {
          const groupServers = servers.filter((server) => server.source === group.source);
          if (groupServers.length === 0) return null;
          return (
            <Box flexDirection="column" key={group.source}>
              <Text bold dimColor>{`${group.label}（${groupServers.length}）`}</Text>
              {groupServers.map((server) => (
                <ServerRow key={server.id} focused={focused?.id === server.id} server={server} />
              ))}
            </Box>
          );
        })}
        {notice === undefined ? null : <Text color={TUI_THEME.success}>{notice}</Text>}
        {error === undefined ? null : <Text color={TUI_THEME.error}>{error}</Text>}
      </Box>
    </PanelFrame>
  );
}

function ServerRow({ server, focused }: { server: McpServerView; focused: boolean }) {
  const status = STATUS[server.status];
  return (
    <Box>
      <Text color={focused ? TUI_THEME.suggestion : undefined}>
        {focused ? `${POINTER} ` : "  "}
      </Text>
      <Text color={status.color}>{`${status.mark} `}</Text>
      <Text bold={focused}>{server.id.padEnd(NAME_COLUMNS).slice(0, NAME_COLUMNS)}</Text>
      <Text color={status.color}>{`${status.label.padEnd(10)} `}</Text>
      <Text dimColor>{server.endpoint.kind}</Text>
      {server.status === "connected" ? <Text dimColor>{`  ${server.toolCount} tools`}</Text> : null}
    </Box>
  );
}

function StatusRow({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <Box>
      <Text dimColor>{`${label.padEnd(10)} `}</Text>
      <Text {...(color === undefined ? {} : { color })}>{value}</Text>
    </Box>
  );
}

function Diagnostics({
  diagnostics,
  columns,
}: {
  diagnostics: readonly string[];
  columns: number;
}) {
  if (diagnostics.length === 0) return null;
  const shown = diagnostics.slice(0, DIAGNOSTIC_LINES);
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={TUI_THEME.warning}>配置问题</Text>
      {shown.map((line) => (
        <Text dimColor key={line}>
          {truncateToWidth(line, Math.max(1, columns - 4))}
        </Text>
      ))}
      {diagnostics.length > shown.length ? (
        <Text dimColor>{`…还有 ${diagnostics.length - shown.length} 条`}</Text>
      ) : null}
    </Box>
  );
}

function endpointText(server: McpServerView): string {
  if (server.endpoint.kind === "http") return server.endpoint.origin;
  const args = server.endpoint.args.length === 0 ? "" : ` ${server.endpoint.args.join(" ")}`;
  return `${server.endpoint.command}${args}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
