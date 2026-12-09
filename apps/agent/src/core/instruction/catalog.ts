/**
 * AGENTS.md 索引：从项目根到当前工作区的逐层发现，每步只 stat 比较元数据。
 * 只负责本地磁盘事实，不读正文、不拼接 prompt。
 */
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { discoverProjectDirectories } from "../workspace/projectRoot";
import type { InstructionIndex, InstructionLoader } from "./contracts";
import { renderInstructionIndex } from "./guidance";

const INSTRUCTION_FILE_NAME = "AGENTS.md";

export interface InstructionIndexOptions {
  /** 非致命磁盘问题（权限、路径异常）的诊断出口。 */
  readonly onWarning?: (message: string) => void;
}

interface FileStamp {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
}

/** 创建按步加载的索引：只保留上一次的元数据，进程结束即消失。 */
export function createInstructionIndex({
  onWarning,
}: InstructionIndexOptions = {}): InstructionLoader {
  let previous = new Map<string, FileStamp>();
  return {
    async load(workspaceRoot: string | null): Promise<InstructionIndex> {
      const files = await statInstructionFiles(workspaceRoot, onWarning);
      const current = new Map<string, FileStamp>();
      const changed: string[] = [];
      for (const file of files) {
        const key = pathKey(file.path);
        const before = previous.get(key);
        current.set(key, file);
        if (before && (before.mtimeMs !== file.mtimeMs || before.size !== file.size)) {
          changed.push(file.path);
        }
      }
      previous = current;
      return { system: renderInstructionIndex(files.map((file) => file.path)), changed };
    },
  };
}

/**
 * 从当前工作区向上找到最近的 `.git` 作为项目根，返回按“根 → 工作区”排序的文件元数据。
 * 没有 `.git` 时只看工作区自身，避免误读工作区之外任意父目录的指令。
 */
async function statInstructionFiles(
  workspaceRoot: string | null,
  onWarning: ((message: string) => void) | undefined,
): Promise<readonly FileStamp[]> {
  if (!workspaceRoot) return [];
  const directories = await discoverProjectDirectories(workspaceRoot);
  const files: FileStamp[] = [];
  for (const directory of directories) {
    const filePath = path.join(directory, INSTRUCTION_FILE_NAME);
    const stamp = await statInstructionFile(filePath, onWarning);
    if (stamp) files.push(stamp);
  }
  return files;
}

async function statInstructionFile(
  filePath: string,
  onWarning: ((message: string) => void) | undefined,
): Promise<FileStamp | undefined> {
  let stat: Stats;
  try {
    stat = await fs.stat(filePath);
  } catch (error) {
    if (!isNotFound(error)) {
      onWarning?.(`读取 AGENTS.md 元数据失败，已跳过：${filePath}（${describeError(error)}）`);
    }
    return undefined;
  }
  if (!stat.isFile()) return undefined;
  return { path: filePath, mtimeMs: stat.mtimeMs, size: stat.size };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Windows 路径大小写不敏感；去重与比较时不能把同一文件当成两条指令。 */
function pathKey(target: string): string {
  return process.platform === "win32" ? target.toLowerCase() : target;
}
