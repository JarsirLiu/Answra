import type { CreateTaskInput, TaskCenterOptions, TaskCheck, TaskRecord } from "./contracts";

/** User task lifecycle; execution is delegated and never inferred from conversation history. */
export class TaskCenter {
  private readonly store: TaskCenterOptions["store"];
  private readonly execution: TaskCenterOptions["execution"];
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly running = new Set<string>();

  constructor({ store, execution, now = () => new Date(), createId }: TaskCenterOptions) {
    this.store = store;
    this.execution = execution;
    this.now = now;
    this.createId = createId;
  }

  async create(input: CreateTaskInput): Promise<TaskRecord> {
    const title = input.title.trim();
    const instruction = input.instruction.trim();
    const completionCriteria = input.completionCriteria.trim();
    if (!title || !instruction || !completionCriteria || !input.sessionId.trim()) {
      throw new Error("Task title, instruction, completion criteria, and session are required");
    }
    const now = this.now().toISOString();
    const task: TaskRecord = {
      taskId: this.createId(),
      title,
      instruction,
      completionCriteria,
      originSessionId: input.sessionId,
      activeSessionId: input.sessionId,
      status: "active",
      summary: "",
      checks: [],
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.create(task);
    return task;
  }

  list(): Promise<readonly TaskRecord[]> {
    return this.store.list();
  }

  async cancel(taskId: string): Promise<TaskRecord> {
    const task = await this.requireTask(taskId);
    if (task.status === "completed" || task.status === "archived") {
      throw new Error(`Cannot cancel task in ${task.status} state`);
    }
    const updated = this.withRevision(task, { status: "cancelled" });
    if (!(await this.store.replace(updated, task.revision))) {
      throw new Error("Task changed while it was being cancelled");
    }
    return updated;
  }

  async runCheck(taskId: string): Promise<TaskRecord> {
    const task = await this.requireTask(taskId);
    if (task.status !== "active") throw new Error(`Cannot check task in ${task.status} state`);
    if (this.running.has(taskId)) throw new Error("Task check is already running");
    this.running.add(taskId);
    const startedAt = this.now().toISOString();
    const checkId = this.createId();
    try {
      const result = await this.execution.execute(task, checkId);
      const finishedAt = this.now().toISOString();
      const check: TaskCheck = {
        checkId,
        startedAt,
        finishedAt,
        outcome: result.outcome,
        summary: result.summary,
        ...(result.detail === undefined ? {} : { detail: result.detail }),
      };
      const updated = this.withRevision(task, {
        status:
          result.outcome === "continue"
            ? "active"
            : result.outcome === "completed"
              ? "completed"
              : "waiting-user",
        summary: result.summary,
        checks: [...task.checks, check],
      });
      if (!(await this.store.replace(updated, task.revision))) {
        throw new Error("Task changed while its check was running");
      }
      return updated;
    } finally {
      this.running.delete(taskId);
    }
  }

  private withRevision(
    task: TaskRecord,
    change: Partial<Pick<TaskRecord, "status" | "summary" | "checks">>,
  ): TaskRecord {
    return {
      ...task,
      ...change,
      revision: task.revision + 1,
      updatedAt: this.now().toISOString(),
    };
  }

  private async requireTask(taskId: string): Promise<TaskRecord> {
    const task = await this.store.get(taskId);
    if (task === undefined) throw new Error(`Task not found: ${taskId}`);
    return task;
  }
}
