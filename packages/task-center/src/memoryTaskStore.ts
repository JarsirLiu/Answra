import type { TaskRecord, TaskStore } from "./contracts";

/** Volatile reference store for contract tests and early composition; it is not durable. */
export class MemoryTaskStore implements TaskStore {
  private readonly tasks = new Map<string, TaskRecord>();

  async create(task: TaskRecord): Promise<void> {
    if (this.tasks.has(task.taskId)) throw new Error(`Task already exists: ${task.taskId}`);
    this.tasks.set(task.taskId, task);
  }

  async get(taskId: string): Promise<TaskRecord | undefined> {
    return this.tasks.get(taskId);
  }

  async list(): Promise<readonly TaskRecord[]> {
    return [...this.tasks.values()].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt),
    );
  }

  async replace(task: TaskRecord, expectedRevision: number): Promise<boolean> {
    const current = this.tasks.get(task.taskId);
    if (current === undefined || current.revision !== expectedRevision) return false;
    this.tasks.set(task.taskId, task);
    return true;
  }
}
