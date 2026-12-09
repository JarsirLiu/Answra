/**
 * MCP 配置契约与解析。
 *
 * 落盘文件是独立的 `mcp.json`，不与模型配置共用 `config.json`：
 * - 全局：`<config dir>/mcp.json`
 * - 项目：`<project root>/.answra/mcp.json`，同名 server 覆盖全局
 *
 * `servers` 用名字作为键（不是数组），这样全局与项目可以按 id 合并，也天然拒绝重复。
 * 条目里的 `id` 由键注入，文件里不允许再写一份。
 *
 * 解析是逐条的：坏条目只产生 `McpDiagnostic` 并跳过，不使整份配置失效；
 * 只有文档根（非对象、版本不符、缺少 servers 对象）才是结构性错误。
 */
import { z } from "zod";

export const MCP_CONFIG_VERSION = 1;

/** server id 进入工具名，限制为小写字母、数字与短横线。 */
const MCP_SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** env/header 的值只接受环境变量引用，禁止把 secret 写进共享配置。 */
const MCP_ENV_REF_PATTERN = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;

export const MCP_SERVER_ID_MAX_LENGTH = 32;
export const MCP_SERVER_TOOL_MAX_COUNT = 128;
export const MCP_ENV_MAX_ENTRIES = 64;
export const MCP_ENV_NAME_MAX_LENGTH = 128;
export const MCP_ENV_VALUE_MAX_LENGTH = 8_192;

export function isMcpServerId(value: unknown): value is string {
  return typeof value === "string" && MCP_SERVER_ID_PATTERN.test(value);
}

export function isMcpEnvReference(value: string): boolean {
  return MCP_ENV_REF_PATTERN.test(value);
}

/** 从 `${env:NAME}` 取出变量名；不是引用时返回 null。 */
export function mcpEnvReferenceName(value: string): string | null {
  return MCP_ENV_REF_PATTERN.exec(value)?.[1] ?? null;
}

const envReferenceSchema = z
  .string()
  .max(MCP_ENV_VALUE_MAX_LENGTH)
  .refine(isMcpEnvReference, "env/header 的值必须是环境变量引用（不接受明文）");

/**
 * MCP 端点常是局域网 IP、`localhost` 或 IPv6 字面量。
 *
 * 不能用 `z.httpUrl()`：zod 4.6 起它对主机名要求“带 TLD 的域名”，
 * `http://10.0.0.5:4041/mcp`、`http://localhost:3000/mcp` 会直接报 `Invalid URL`。
 * `z.url()` 只校验「可解析 + 协议匹配」，主机形态交给传输层。
 */
const httpUrlSchema = z
  .url({ protocol: /^https?$/, error: "url 必须是 http/https 地址" })
  .max(2_048);

const envRecordSchema = z
  .record(z.string().min(1).max(MCP_ENV_NAME_MAX_LENGTH), envReferenceSchema)
  .refine(
    (record) => Object.keys(record).length <= MCP_ENV_MAX_ENTRIES,
    `env/header 最多 ${MCP_ENV_MAX_ENTRIES} 项`,
  );

const commonServerFields = {
  id: z.string().regex(MCP_SERVER_ID_PATTERN, "server id 只能是小写字母、数字与短横线"),
  label: z.string().min(1).max(64).optional(),
  enabled: z.boolean(),
  allowedTools: z.array(z.string().min(1).max(128)).max(MCP_SERVER_TOOL_MAX_COUNT).optional(),
};

const stdioServerSchema = z.strictObject({
  ...commonServerFields,
  transport: z.literal("stdio"),
  command: z.string().min(1).max(1_024),
  args: z.array(z.string().max(4_096)).max(128).optional(),
  env: envRecordSchema.optional(),
  cwd: z.string().min(1).max(4_096).optional(),
});

const httpServerSchema = z.strictObject({
  ...commonServerFields,
  transport: z.literal("http"),
  url: httpUrlSchema,
  headers: envRecordSchema.optional(),
});

const mcpServerConfigSchema = z.discriminatedUnion("transport", [
  stdioServerSchema,
  httpServerSchema,
]);

/** 单条落盘配置：`id` 来自 `servers` 的键，不在文件内容里重复。 */
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>;

/** 单条配置的解析失败；调用方据此输出状态，不中断其他条目。 */
export interface McpDiagnostic {
  /** 相对文档根的路径，例如 `servers.files.command`。 */
  readonly path: string;
  readonly message: string;
}

export interface ParsedMcpDocument {
  /** 通过校验的 server，按文件顺序。 */
  readonly servers: readonly McpServerConfig[];
  /** 值为 `null` 的 server 名；项目配置用它移除全局 server。 */
  readonly removed: readonly string[];
  /** 项目级禁用列表；被点名的 server 保留配置但不在本项目连接。 */
  readonly disabled: readonly string[];
  readonly diagnostics: readonly McpDiagnostic[];
}

/**
 * 解析一份 `mcp.json`。结构性错误抛 `Error`，单条错误进 `diagnostics`。
 * 版本必须显式写出，避免未来格式变化被静默按 v1 读取。
 */
export function parseMcpDocument(input: unknown): ParsedMcpDocument {
  if (!isRecord(input)) throw new Error("MCP 配置必须是对象。");
  if (input.version !== MCP_CONFIG_VERSION) {
    throw new Error(`不支持的 MCP 配置版本：${String(input.version)}。`);
  }
  if (!isRecord(input.servers)) throw new Error("MCP 配置缺少 servers 对象。");

  const servers: McpServerConfig[] = [];
  const removed: string[] = [];
  const disabled: string[] = [];
  const diagnostics: McpDiagnostic[] = [];

  disabled.push(...parseDisabled(input.disabled, diagnostics));

  for (const [id, value] of Object.entries(input.servers)) {
    const path = `servers.${id}`;
    if (!isMcpServerId(id)) {
      diagnostics.push({ path, message: "server 名只能是小写字母、数字与短横线" });
      continue;
    }
    if (value === null) {
      removed.push(id);
      continue;
    }
    if (isRecord(value) && "id" in value) {
      diagnostics.push({ path, message: "不要写 id，server 名由对象键决定" });
      continue;
    }
    const result = mcpServerConfigSchema.safeParse(isRecord(value) ? { ...value, id } : value);
    if (!result.success) {
      diagnostics.push({ path, message: describeIssue(result.error) });
      continue;
    }
    servers.push(result.data);
  }

  return { servers, removed, disabled, diagnostics };
}

function parseDisabled(value: unknown, diagnostics: McpDiagnostic[]): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("MCP 配置的 disabled 必须是数组。");
  const disabled: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isMcpServerId(entry)) {
      diagnostics.push({
        path: `disabled.${index}`,
        message: "server 名只能是小写字母、数字与短横线",
      });
      continue;
    }
    if (!disabled.includes(entry)) disabled.push(entry);
  }
  return disabled;
}

/**
 * 按 id 合并两层配置：`overlay` 覆盖 `base` 的同名项，`overlay.removed` 删除 `base` 的项。
 * 未被覆盖的项保持原有顺序，新项追加在后。
 */
export function mergeMcpServers(
  base: readonly McpServerConfig[],
  overlay: Pick<ParsedMcpDocument, "servers" | "removed">,
): readonly McpServerConfig[] {
  const removed = new Set(overlay.removed);
  const merged = new Map<string, McpServerConfig>();
  for (const server of base) {
    if (!removed.has(server.id)) merged.set(server.id, server);
  }
  for (const server of overlay.servers) merged.set(server.id, server);
  return [...merged.values()];
}

/** 宿主解析 `${env:NAME}` 后的定义；env/header 已是真实值，只在进程内流转。 */
export interface McpServerDefinition {
  readonly id: string;
  readonly label?: string;
  readonly transport: "stdio" | "http";
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly allowedTools?: readonly string[];
}

export type McpServerSkipKind = "disabled" | "missing-env" | "duplicate";

export interface McpServerSkip {
  readonly id: string;
  readonly reason: string;
  readonly kind: McpServerSkipKind;
}

export interface McpServerResolution {
  /** 已解析且可启动的 server。 */
  readonly servers: readonly McpServerDefinition[];
  /** 被禁用或缺少环境变量的 server；宿主据此输出状态，不启动半配置进程。 */
  readonly disabled: readonly McpServerSkip[];
}

export function resolveMcpServers(
  configs: readonly McpServerConfig[],
  environment: Readonly<Record<string, string | undefined>>,
  projectDisabled: ReadonlySet<string> = new Set(),
): McpServerResolution {
  const servers: McpServerDefinition[] = [];
  const disabled: McpServerSkip[] = [];
  const seen = new Set<string>();

  for (const config of configs) {
    if (seen.has(config.id)) {
      disabled.push({ id: config.id, reason: "server id 重复", kind: "duplicate" });
      continue;
    }
    seen.add(config.id);
    if (projectDisabled.has(config.id)) {
      disabled.push({ id: config.id, reason: "已在本项目禁用（/mcp 可开启）", kind: "disabled" });
      continue;
    }
    if (!config.enabled) {
      disabled.push({ id: config.id, reason: "配置中已禁用（enabled=false）", kind: "disabled" });
      continue;
    }

    const resolved = resolveReferences(config, environment);
    if (resolved.missing.length > 0) {
      disabled.push({
        id: config.id,
        reason: `缺少环境变量：${resolved.missing.join(", ")}`,
        kind: "missing-env",
      });
      continue;
    }
    servers.push(resolved.definition);
  }

  return { servers, disabled };
}

function resolveReferences(
  config: McpServerConfig,
  environment: Readonly<Record<string, string | undefined>>,
): { definition: McpServerDefinition; missing: string[] } {
  const missing: string[] = [];
  const env = resolveRecord(
    config.transport === "stdio" ? config.env : undefined,
    environment,
    missing,
  );
  const headers = resolveRecord(
    config.transport === "http" ? config.headers : undefined,
    environment,
    missing,
  );

  const definition: McpServerDefinition = {
    id: config.id,
    ...(config.label === undefined ? {} : { label: config.label }),
    transport: config.transport,
    ...(config.transport === "stdio"
      ? {
          command: config.command,
          ...(config.args === undefined ? {} : { args: [...config.args] }),
          ...(env === undefined ? {} : { env }),
          ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
        }
      : {
          url: config.url,
          ...(headers === undefined ? {} : { headers }),
        }),
    ...(config.allowedTools === undefined ? {} : { allowedTools: [...config.allowedTools] }),
  };
  return { definition, missing };
}

function resolveRecord(
  record: Readonly<Record<string, string>> | undefined,
  environment: Readonly<Record<string, string | undefined>>,
  missing: string[],
): Record<string, string> | undefined {
  if (record === undefined) return undefined;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    const name = mcpEnvReferenceName(value);
    if (name === null) {
      missing.push(key);
      continue;
    }
    const actual = environment[name];
    if (actual === undefined) {
      missing.push(name);
      continue;
    }
    resolved[key] = actual;
  }
  return resolved;
}

function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return "未知错误";
  const path = issue.path.join(".");
  return path === "" ? issue.message : `${path}：${issue.message}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
