/** TUI 本地命令目录：帮助、slash 解析与输入补全的唯一元数据来源；不触达 Agent 运行时。 */
import type { RemoteCapability } from "@answra/shared/schema";
import { ALWAYS_AVAILABLE, idleOnly, type TuiAccess } from "./access";

export type TuiCommandAvailability = "any" | "local" | "remote";

export type TuiCommandKind =
  | "help"
  | "clear"
  | "new"
  | "sessions"
  | "skills"
  | "mcp"
  | "resume"
  | "delete"
  | "compact"
  | "exit"
  | "model"
  | "provider"
  | "effort"
  | "login"
  | "logout"
  | "status"
  | "remote"
  | "connect"
  | "disconnect";

export interface TuiCommandHelpDetail {
  readonly usage: string;
  readonly summary: string;
}

export interface TuiCommandSpec {
  readonly kind: TuiCommandKind;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly summary: string;
  readonly argumentHint?: string;
  /** 帮助页展示用法；缺省由 tuiCommandUsage 生成。 */
  readonly helpUsage?: string;
  /** 帮助页额外用法；首行用法与 summary 由目录自动生成。 */
  readonly helpDetails?: readonly TuiCommandHelpDetail[];
  /** 运行/压缩中是否允许执行；拒绝时使用 action 生成唯一提示。 */
  readonly access: TuiAccess;
  /** 入口作用域：只在本机、只在远程，或两者都可。 */
  readonly availability: TuiCommandAvailability;
  /** 执行所需的目标能力；缺省表示不依赖远程能力。 */
  readonly requires?: RemoteCapability;
}

export const TUI_COMMANDS: readonly TuiCommandSpec[] = [
  {
    kind: "help",
    name: "help",
    summary: "显示本帮助",
    access: ALWAYS_AVAILABLE,
    availability: "any",
  },
  {
    kind: "clear",
    name: "clear",
    summary: "清空当前会话 transcript",
    access: idleOnly("清除会话", "active"),
    availability: "any",
  },
  {
    kind: "new",
    name: "new",
    summary: "新建会话并回到欢迎页",
    access: ALWAYS_AVAILABLE,
    availability: "any",
  },
  {
    kind: "sessions",
    name: "sessions",
    summary: "浏览并恢复当前 workspace 的历史会话",
    access: ALWAYS_AVAILABLE,
    availability: "any",
    requires: "sessions",
  },
  {
    kind: "skills",
    name: "skills",
    summary: "浏览当前会话可用的 skill",
    access: ALWAYS_AVAILABLE,
    availability: "any",
    requires: "skills",
  },
  {
    kind: "mcp",
    name: "mcp",
    summary: "查看并管理 MCP server 连接",
    argumentHint: "[reconnect|enable|disable] [name|all]",
    helpUsage: "/mcp [reconnect <name|all> | enable <name> | disable <name>]",
    helpDetails: [
      { usage: "/mcp", summary: "打开 server 列表：状态、工具与错误详情" },
      { usage: "/mcp reconnect <name|all>", summary: "重连指定 server；all 重试全部失败项" },
      { usage: "/mcp enable|disable <name>", summary: "在本项目启停 server，不删除配置" },
    ],
    access: idleOnly("管理 MCP server"),
    availability: "local",
  },
  {
    kind: "resume",
    name: "resume",
    summary: "恢复历史会话",
    argumentHint: "<ID|前缀>",
    access: ALWAYS_AVAILABLE,
    availability: "any",
    requires: "sessions",
  },
  {
    kind: "delete",
    name: "delete",
    summary: "删除后台或历史会话",
    argumentHint: "<ID>",
    // 后台/历史会话不依赖活动会话是否运行；当前会话仍由控制器要求空闲。
    access: ALWAYS_AVAILABLE,
    availability: "any",
    requires: "session-delete",
  },
  {
    kind: "compact",
    name: "compact",
    summary: "压缩当前会话上下文，可附加摘要指令",
    argumentHint: "[instructions]",
    helpUsage: "/compact [instructions]",
    access: idleOnly("压缩会话"),
    availability: "any",
    requires: "compaction",
  },
  {
    kind: "model",
    name: "model",
    summary: "选择或切换模型",
    argumentHint: "<ID>",
    helpUsage: "/model",
    helpDetails: [{ usage: "/model <ID>", summary: "切换并保存 chat 模型" }],
    access: idleOnly("切换模型"),
    availability: "any",
    requires: "model-settings",
  },
  {
    kind: "provider",
    name: "provider",
    aliases: ["providers"],
    summary: "切换或添加模型厂商",
    helpUsage: "/provider",
    helpDetails: [
      { usage: "/provider", summary: "列出全部厂商；Enter 切换/配置，e 编辑当前项或已保存项" },
    ],
    access: idleOnly("切换模型厂商"),
    availability: "any",
    requires: "model-saved",
  },
  {
    kind: "effort",
    name: "effort",
    summary: "设置当前模型的推理强度（答题固定 low）",
    argumentHint: "[档位|default]",
    helpUsage: "/effort [档位|default]",
    helpDetails: [
      { usage: "/effort", summary: "打开档位选择面板（只列出当前厂商支持的档位）" },
      { usage: "/effort <档位>", summary: "保存并立即生效，只影响当前模型" },
      { usage: "/effort default", summary: "恢复为厂商默认（不发送参数）" },
    ],
    access: idleOnly("设置推理强度"),
    availability: "local",
    requires: "model-settings",
  },
  {
    kind: "login",
    name: "login",
    summary: "打开浏览器登录 Answra 账号",
    access: idleOnly("登录"),
    availability: "local",
  },
  {
    kind: "logout",
    name: "logout",
    summary: "退出 Answra 账号",
    access: idleOnly("退出登录"),
    availability: "local",
  },
  {
    kind: "status",
    name: "status",
    summary: "查看账号登录状态",
    access: ALWAYS_AVAILABLE,
    availability: "local",
  },
  {
    kind: "remote",
    name: "remote",
    summary: "开启或撤销本机远程 host",
    helpUsage: "/remote [revoke]",
    helpDetails: [
      { usage: "/remote", summary: "开启 host；已开启时显示连接码" },
      { usage: "/remote revoke", summary: "撤销连接码并停止 host" },
    ],
    access: idleOnly("管理远程连接"),
    availability: "local",
  },
  {
    kind: "connect",
    name: "connect",
    summary: "连接另一台 CLI host 并切换执行目标",
    argumentHint: "[连接码|--code]",
    helpUsage: "/connect [连接码]",
    helpDetails: [
      { usage: "/connect", summary: "使用已保存连接码；没有时提示输入" },
      { usage: "/connect <连接码>", summary: "用给定连接码配对并保存" },
      { usage: "/connect --code", summary: "忽略已保存凭据，重新输入连接码" },
    ],
    access: idleOnly("连接远程"),
    availability: "local",
  },
  {
    kind: "disconnect",
    name: "disconnect",
    summary: "断开远程并回到本机会话",
    access: idleOnly("断开远程"),
    availability: "remote",
  },
  {
    kind: "exit",
    name: "exit",
    aliases: ["quit"],
    summary: "退出 TUI（/quit 同义）",
    access: ALWAYS_AVAILABLE,
    availability: "any",
  },
];

export function findTuiCommand(name: string): TuiCommandSpec | undefined {
  const normalized = name.toLowerCase();
  return TUI_COMMANDS.find(
    (command) =>
      command.name === normalized ||
      command.aliases?.some((alias) => alias === normalized) === true,
  );
}

export function suggestTuiCommands(
  prefix: string,
  recentNames: readonly string[] = [],
): readonly TuiCommandSpec[] {
  const normalized = prefix.toLowerCase();
  if (normalized === "") {
    const seen = new Set<string>();
    const ordered: TuiCommandSpec[] = [];
    for (const name of recentNames) {
      const command = findTuiCommand(name);
      if (command !== undefined && !seen.has(command.name)) {
        seen.add(command.name);
        ordered.push(command);
      }
    }
    for (const command of TUI_COMMANDS) {
      if (!seen.has(command.name)) ordered.push(command);
    }
    return ordered;
  }
  return TUI_COMMANDS.map((command, index) => ({
    command,
    index,
    score: commandMatchScore(command, normalized),
  }))
    .filter(
      (entry): entry is { command: TuiCommandSpec; index: number; score: number } =>
        entry.score !== undefined,
    )
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map((entry) => entry.command);
}

function commandMatchScore(command: TuiCommandSpec, query: string): number | undefined {
  if (command.name === query) return 0;
  if (command.aliases?.includes(query) === true) return 1;
  if (command.name.startsWith(query)) return 2;
  if (command.aliases?.some((alias) => alias.startsWith(query)) === true) return 3;
  if (command.summary.toLowerCase().includes(query)) return 4;
  return undefined;
}

/** 命令名后没有参数，或只有恰好一个尾随空格时，返回该命令的参数提示。 */
export function tuiCommandArgumentHint(value: string): string | undefined {
  const match = /^\/([^\s]+)( ?)$/.exec(value);
  const name = match?.[1];
  if (name === undefined) return undefined;
  return findTuiCommand(name)?.argumentHint;
}

export function completeTuiCommand(command: TuiCommandSpec): string {
  return `/${command.name}${command.argumentHint === undefined ? "" : " "}`;
}

export function tuiCommandUsage(command: TuiCommandSpec): string {
  return `/${command.name}${command.argumentHint === undefined ? "" : ` ${command.argumentHint}`}`;
}

export function tuiCommandHelpUsage(command: TuiCommandSpec): string {
  return command.helpUsage ?? tuiCommandUsage(command);
}

/** 只有输入以 `/` 开头且尚未输入空白时，才把剩余部分当作命令前缀。 */
export function tuiCommandPrefix(value: string): string | undefined {
  if (!value.startsWith("/") || /\s/.test(value)) return undefined;
  return value.slice(1);
}
