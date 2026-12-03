/**
 * MCP 配置文件的读取：与模型配置完全分离。
 *
 * 全局文件在共享配置目录，项目文件在项目根的 `.answra/` 下。
 * 这里只负责“文件 → 解析结果”，不做合并、环境变量解析或连接；
 * 合并规则属于 `@answra/shared/schema`，宿主负责组合两层结果。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  MCP_CONFIG_VERSION,
  type ParsedMcpDocument,
  parseMcpDocument,
} from "@answra/shared/schema";
import { MCP_CONFIG_FILE, MCP_PROJECT_DIR } from "./paths";

/** 项目级 MCP 配置路径；`projectRoot` 由调用方用 `findProjectRoot` 解析。 */
export function projectMcpConfigPath(projectRoot: string): string {
  return path.join(projectRoot, MCP_PROJECT_DIR, MCP_CONFIG_FILE);
}

/**
 * 读取并解析一份 `mcp.json`。文件不存在返回 `null`（正常状态）；
 * JSON 损坏或文档结构错误抛错，由调用方决定是否继续使用另一层配置。
 */
export async function readMcpConfig(filePath: string): Promise<ParsedMcpDocument | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`MCP 配置不是合法 JSON：${filePath}`, { cause: error });
  }
  return parseMcpDocument(parsed);
}

/**
 * 只改项目级 `disabled` 列表，保留文件里的其他字段。
 *
 * `/mcp` 面板的启停走这里：不复制 server 定义，避免全局配置更新后项目层留下过期副本。
 * 文件不存在时创建最小文档；JSON 损坏或结构错误直接抛错，绝不覆盖用户文件。
 */
export async function updateDisabledMcpServers(
  filePath: string,
  update: (current: readonly string[]) => readonly string[],
): Promise<readonly string[]> {
  const raw = await readRawDocument(filePath);
  const base = raw ?? { version: MCP_CONFIG_VERSION, servers: {} };
  const parsed = parseMcpDocument(base);
  const next = [...new Set(update(parsed.disabled))];
  const document: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  if (next.length === 0) {
    delete document.disabled;
  } else {
    document.disabled = next;
  }
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return next;
}

async function readRawDocument(filePath: string): Promise<unknown | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`MCP 配置不是合法 JSON：${filePath}`, { cause: error });
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}
