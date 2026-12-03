/**
 * Skill 目录扫描：遍历三类来源、解析 frontmatter、校验路径安全并按优先级合并同名 skill。
 * 不做索引渲染、不读 profile 策略、不缓存——缓存由调用方按会话持有。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { discoverProjectDirectories } from "../workspace/projectRoot";
import {
  SKILL_FILE_MAX_BYTES,
  SKILL_SOURCE_PRECEDENCE,
  type SkillInfo,
  type SkillRoots,
  type SkillSourceKind,
} from "./contracts";
import { parseSkillDocument } from "./frontmatter";

/** skill 文件的两种合法形态：来源根下的 `<name>.md`，或子目录内的 `SKILL.md`。 */
const SKILL_FILE_BASENAME = "SKILL.md";

/** 按契约顺序遍历的来源；顺序即优先级由低到高，后者覆盖前者。 */
const SOURCE_ORDER: readonly SkillSourceKind[] = ["builtin", "user", "workspace"];

export interface SkillCatalog {
  /** 合并后的 skill，按 name 升序；同名只保留最高优先级的来源。 */
  list(): readonly SkillInfo[];
  /** 按 name 查表；未命中返回 undefined。绝不接受路径。 */
  find(name: string): SkillInfo | undefined;
  /**
   * 最近一次扫描使用的来源根目录。
   * 只用于诊断（例如空 catalog 时告诉模型扫了哪里），不代表每个根都真实存在。
   */
  roots(): SkillRoots;
}

/** 一次重扫的变化摘要；宿主用它决定是否提示用户，不参与模型上下文。 */
export interface SkillRefreshResult {
  readonly skills: readonly SkillInfo[];
  readonly changed: boolean;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly updated: readonly string[];
  /** 本次扫描跳过的文件与原因；可能为空。 */
  readonly warnings: readonly string[];
  /** 扫描本身失败时的原因；失败时保留上一份目录。 */
  readonly error?: string;
}

export interface LazySkillCatalog {
  /**
   * 会话可见的 catalog。扫描在首次 prepare 前异步完成；
   * 未完成时 `list()`/`find()` 返回空，不阻塞 prepare，也不伪造内容。
   */
  readonly catalog: SkillCatalog;
  /** 等待当前扫描完成并返回最新结果；供需要确定结果的调用方（测试、诊断）使用。 */
  ready(): Promise<readonly SkillInfo[]>;
  /**
   * 重扫当前来源根。发送前调用，让新增 / 修改 / 删除的 skill 在下一轮生效。
   * 扫描失败时保留上一份目录，不把可用 skill 清空。
   */
  refresh(): Promise<SkillRefreshResult>;
  /**
   * 更换工作区根并重扫。工作区根是运行时下发的（workspace-context 命令），
   * 启动时未知，因此必须支持后续替换；传 null 表示当前没有工作区。
   */
  setWorkspaceRoot(workspaceRoot: string | null): Promise<readonly SkillInfo[]>;
  /** 释放订阅，不再接受扫描结果。 */
  dispose(): void;
}

/** 工作区根下逐层查找的 skill 目录名。 */
const WORKSPACE_SKILL_SEGMENTS = [".agents", "skills"];

/**
 * 启动即触发扫描，结果在到达后替换空 catalog。
 * 扫描失败按"没有 skill"处理并告警：skill 不是核心对话的必需能力。
 */
export function createLazySkillCatalog(
  roots: SkillRoots,
  onWarning?: (message: string) => void,
): LazySkillCatalog {
  let current: readonly SkillInfo[] = [];
  let currentRoots: SkillRoots = roots;
  let disposed = false;
  let pending: SkillRoots = roots;
  let generation = 0;

  const catalog: SkillCatalog = {
    list: () => current,
    find: (name: string) => current.find((skill) => skill.name === name),
    roots: () => currentRoots,
  };

  async function scan(target: SkillRoots, resetOnError: boolean): Promise<SkillRefreshResult> {
    const mine = ++generation;
    const warnings: string[] = [];
    try {
      const scanned = await scanSkills(target, (message) => {
        warnings.push(message);
        onWarning?.(message);
      });
      // 迟到的扫描结果必须丢弃：工作区可能已经换了一个。
      if (disposed || mine !== generation) {
        return { ...emptyRefresh(current), warnings };
      }
      const next = scanned.list();
      const result = diffSkills(current, next);
      current = next;
      currentRoots = target;
      return { ...result, warnings };
    } catch (error) {
      const message = describeError(error);
      onWarning?.(`skill 扫描失败：${message}`);
      if (!disposed && mine === generation && resetOnError) {
        current = [];
        currentRoots = target;
      }
      return { ...emptyRefresh(current), warnings, error: message };
    }
  }

  const initial = scan(pending, true);

  return {
    catalog,
    async ready() {
      await initial;
      return current;
    },
    refresh: () => scan(pending, false),
    setWorkspaceRoot: (workspaceRoot: string | null) => {
      pending = { ...pending, workspaceRoot };
      return scan(pending, true).then((result) => result.skills);
    },
    dispose: () => {
      disposed = true;
    },
  };
}

function emptyRefresh(skills: readonly SkillInfo[]): Omit<SkillRefreshResult, "warnings"> {
  return { skills, changed: false, added: [], removed: [], updated: [] };
}

function diffSkills(
  previous: readonly SkillInfo[],
  next: readonly SkillInfo[],
): Omit<SkillRefreshResult, "warnings"> {
  const before = new Map(previous.map((skill) => [skill.name, skill]));
  const after = new Map(next.map((skill) => [skill.name, skill]));

  const added = next.filter((skill) => !before.has(skill.name)).map((skill) => skill.name);
  const removed = previous.filter((skill) => !after.has(skill.name)).map((skill) => skill.name);
  const updated = next
    .filter((skill) => {
      const old = before.get(skill.name);
      return old !== undefined && !sameSkill(old, skill);
    })
    .map((skill) => skill.name);

  return {
    skills: next,
    changed: added.length > 0 || removed.length > 0 || updated.length > 0,
    added,
    removed,
    updated,
  };
}

function sameSkill(left: SkillInfo, right: SkillInfo): boolean {
  return (
    left.source === right.source &&
    left.directory === right.directory &&
    left.description === right.description &&
    left.content === right.content
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 扫描全部来源；单个来源不可读或单个文件非法只跳过，不抛错。 */
export async function scanSkills(
  roots: SkillRoots,
  onWarning?: (message: string) => void,
): Promise<SkillCatalog> {
  const merged = new Map<string, SkillInfo>();

  for (const source of SOURCE_ORDER) {
    for (const root of await resolveSourceRoots(roots, source)) {
      const skills = await scanSource(root, source, onWarning);
      for (const skill of skills) {
        const existing = merged.get(skill.name);
        if (existing) {
          const existingPrecedence = SKILL_SOURCE_PRECEDENCE[existing.source];
          const incomingPrecedence = SKILL_SOURCE_PRECEDENCE[skill.source];
          if (existingPrecedence > incomingPrecedence) continue;
          // 同来源重名没有“谁更近”的规则，保留先扫到的；另一份不能静默消失。
          if (existingPrecedence === incomingPrecedence) {
            onWarning?.(
              `skill 重名「${skill.name}」，已保留 ${existing.directory}，忽略 ${skill.directory}`,
            );
            continue;
          }
        }
        merged.set(skill.name, skill);
      }
    }
  }

  const list = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  const byName = new Map(list.map((skill) => [skill.name, skill]));
  return {
    list: () => list,
    find: (name: string) => byName.get(name),
    roots: () => roots,
  };
}

/** 单个来源可能对应多个物理目录；工作区来源按“近 → 远”返回。 */
async function resolveSourceRoots(
  roots: SkillRoots,
  source: SkillSourceKind,
): Promise<readonly string[]> {
  switch (source) {
    case "builtin":
      return roots.builtin ? [roots.builtin] : [];
    case "user":
      return roots.user ? [roots.user] : [];
    case "workspace":
      return roots.workspaceRoot ? discoverWorkspaceSkillRoots(roots.workspaceRoot) : [];
  }
}

/**
 * 工作区 skill 目录：从工作区根向上到项目根逐层取 `.agents/skills`。
 * 返回“最近 → 项目根”，让近层同名 skill 先进入合并结果并覆盖远层。
 */
async function discoverWorkspaceSkillRoots(workspaceRoot: string): Promise<readonly string[]> {
  const directories = await discoverProjectDirectories(workspaceRoot);
  return directories
    .slice()
    .reverse()
    .map((directory) => path.join(directory, ...WORKSPACE_SKILL_SEGMENTS));
}

async function scanSource(
  root: string,
  source: SkillSourceKind,
  onWarning: ((message: string) => void) | undefined,
): Promise<readonly SkillInfo[]> {
  const resolvedRoot = await resolveRealPath(root, onWarning);
  if (!resolvedRoot) return [];

  let entries: string[];
  try {
    entries = await fs.readdir(resolvedRoot);
  } catch {
    // 来源目录不存在是正常状态（如用户从未创建 ~/.answra/skills）。
    return [];
  }

  const skills: SkillInfo[] = [];
  for (const entry of entries.sort()) {
    const candidate = await resolveSkillFile(resolvedRoot, entry, onWarning);
    if (!candidate) continue;
    const skill = await readSkill(candidate, resolvedRoot, source, onWarning);
    if (skill) skills.push(skill);
  }
  return skills;
}

/** 定位条目对应的 skill 文件，并确认它没有通过软链接逃逸出扫描根。 */
async function resolveSkillFile(
  root: string,
  entry: string,
  onWarning: ((message: string) => void) | undefined,
): Promise<string | undefined> {
  const entryPath = path.join(root, entry);
  const stat = await safeStat(entryPath, onWarning);
  if (!stat) return undefined;

  if (stat.isDirectory()) {
    const skillFile = await resolveRealPath(path.join(entryPath, SKILL_FILE_BASENAME), onWarning);
    return skillFile && isInside(root, skillFile) ? skillFile : undefined;
  }

  if (stat.isFile() && entry.toLowerCase().endsWith(".md")) {
    const real = await resolveRealPath(entryPath, onWarning);
    return real && isInside(root, real) ? real : undefined;
  }

  return undefined;
}

async function readSkill(
  filePath: string,
  root: string,
  source: SkillSourceKind,
  onWarning: ((message: string) => void) | undefined,
): Promise<SkillInfo | undefined> {
  const stat = await safeStat(filePath, onWarning);
  if (!stat || stat.size > SKILL_FILE_MAX_BYTES) {
    if (stat && stat.size > SKILL_FILE_MAX_BYTES) {
      onWarning?.(`skill 文件超过 ${SKILL_FILE_MAX_BYTES} 字节，已跳过：${filePath}`);
    }
    return undefined;
  }

  let text: string;
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    onWarning?.(`skill 文件无法读取，已跳过：${filePath}（${describeError(error)}）`);
    return undefined;
  }

  const parsed = parseSkillDocument(text);
  if (!parsed) {
    onWarning?.(`skill 文件缺少合法 frontmatter，已跳过：${filePath}`);
    return undefined;
  }

  const directory = path.dirname(filePath);
  const name = parsed.frontmatter.name ?? derivedName(filePath, root);
  if (!name || name !== path.basename(name)) {
    onWarning?.(`skill 名称非法，已跳过：${filePath}`);
    return undefined;
  }

  // description 缺失时仍保留 skill：可以按名称加载，只是模型无法主动匹配。
  const description = parsed.frontmatter.description;
  if (!description) {
    onWarning?.(`skill 缺少 description，只能按名称加载：${filePath}`);
  }

  return { name, description: description ?? "", directory, content: parsed.content, source };
}

/**
 * 没有显式 name 时按位置推断：`<root>/<dir>/SKILL.md` 用目录名，
 * 直接放在来源根下的 `<name>.md` 用文件名。
 */
function derivedName(filePath: string, root: string): string | undefined {
  if (path.basename(filePath) === SKILL_FILE_BASENAME) {
    return path.basename(path.dirname(filePath));
  }
  if (path.dirname(filePath) !== root) return undefined;
  return path.basename(filePath, path.extname(filePath));
}

async function safeStat(target: string, onWarning: ((message: string) => void) | undefined) {
  try {
    return await fs.stat(target);
  } catch (error) {
    // 不存在是正常状态（可选来源根、扫描期间被删的条目）；存在但读不了必须让用户看到。
    if (!isMissingPath(error)) {
      onWarning?.(`无法读取路径，已跳过：${target}（${describeError(error)}）`);
    }
    return undefined;
  }
}

async function resolveRealPath(
  target: string,
  onWarning: ((message: string) => void) | undefined,
): Promise<string | undefined> {
  try {
    return await fs.realpath(target);
  } catch (error) {
    if (!isMissingPath(error)) {
      onWarning?.(`无法解析路径，已跳过：${target}（${describeError(error)}）`);
    }
    return undefined;
  }
}

/** 只有“路径不存在”可以静默；权限、软链接环等错误必须进入 warning。 */
function isMissingPath(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/** 路径必须落在根目录之内（含根自身）；用相对路径判断，避免前缀字符串误判。 */
function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative === "") return true;
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}
