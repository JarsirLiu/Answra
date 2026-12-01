/** Task-center product contracts; no Agent, host, database, or scheduler types leak here. */

export type TaskStatus =
  | "active"
  | "waiting-user"
  | "paused"
  | "stalled"
  | "completed"
  | "cancelled"
  | "archived";

export interface TaskCheck {
  readonly checkId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: "continue" | "waiting-user" | "completed";
  readonly summary: string;
  readonly detail?: string;
}

export interface TaskRecord {
  readonly taskId: string;
  readonly title: string;
  readonly instruction: string;
  readonly completionCriteria: string;
  readonly originSessionId: string;
  readonly activeSessionId: string;
  readonly status: TaskStatus;
  readonly summary: string;
  readonly checks: readonly TaskCheck[];
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateTaskInput {
  readonly title: string;
  readonly instruction: string;
  readonly completionCriteria: string;
  readonly sessionId: string;
}

export interface TaskExecutionResult {
  readonly outcome: TaskCheck["outcome"];
  readonly summary: string;
  readonly detail?: string;
}

export interface TaskStore {
  create(task: TaskRecord): Promise<void>;
  get(taskId: string): Promise<TaskRecord | undefined>;
  list(): Promise<readonly TaskRecord[]>;
  /** Compare-and-set prevents a late check from overwriting cancellation or another update. */
  replace(task: TaskRecord, expectedRevision: number): Promise<boolean>;
}

/** Adapter supplied by an execution system such as Agent, a human, or a test fake. */
export interface TaskExecutionPort {
  execute(task: TaskRecord, checkId: string): Promise<TaskExecutionResult>;
}

export interface TaskCenterOptions {
  readonly store: TaskStore;
  readonly execution: TaskExecutionPort;
  readonly now?: () => Date;
  readonly createId: () => string;
}
