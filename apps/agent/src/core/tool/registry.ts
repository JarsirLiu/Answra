/** 工具启动期静态注册表：注册、查询，并把授权选择委托给 toolSet 生成 AI SDK ToolSet。 */
import type { ToolSet } from "ai";
import type {
  AnyToolEntry,
  ToolAuthorization,
  ToolEntry,
  ToolId,
  ToolSessionContext,
  ToolWorkerPaths,
} from "./contracts";
import { createAuthorizedToolSet } from "./toolSet";

export interface ToolRegistryOptions {
  readonly workerPaths?: ToolWorkerPaths;
}

export class ToolRegistry {
  private readonly entries = new Map<ToolId, AnyToolEntry>();
  private readonly workerPaths: ToolWorkerPaths | undefined;

  constructor(options: ToolRegistryOptions = {}) {
    this.workerPaths = options.workerPaths;
  }

  register<Input, Output>(entry: ToolEntry<Input, Output>): void {
    if (this.entries.has(entry.id)) throw new Error(`工具已注册：${entry.id}`);
    this.entries.set(entry.id, entry);
  }

  /** 只从注册表摘除，不释放条目持有的连接；连接生命周期由注册方管理。 */
  unregister(id: ToolId): void {
    this.entries.delete(id);
  }

  list(): readonly AnyToolEntry[] {
    return [...this.entries.values()];
  }

  require(id: ToolId): AnyToolEntry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`工具未注册：${id}`);
    return entry;
  }

  /** 关闭注册表并释放工具持有的进程、会话等长生命周期资源。 */
  async dispose(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map((entry) => entry.dispose?.()));
  }

  /** 授权是纯选择：只把声明的 id 投影成 ToolSet，不执行、不改名字。 */
  authorize(authorization: ToolAuthorization, context: ToolSessionContext): ToolSet {
    return createAuthorizedToolSet({
      entries: this.list(),
      authorization,
      context,
      ...(this.workerPaths === undefined ? {} : { workerPaths: this.workerPaths }),
    });
  }
}
