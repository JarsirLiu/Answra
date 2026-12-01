/** 活动目标切换：唯一写 `active`，切换前要求空闲，失败回滚到原目标。 */
import type { TuiRuntime } from "../commands/access";
import type { TuiRunController } from "../runController";
import type { TuiTarget } from "./target";

export class TuiTargetController {
  private active: TuiTarget;

  constructor(initial: TuiTarget) {
    this.active = initial;
  }

  get target(): TuiTarget {
    return this.active;
  }

  get controller(): TuiRunController {
    return this.active.controller;
  }

  runtime(): TuiRuntime {
    return this.active.controller.runtime();
  }

  async switchTo(next: TuiTarget): Promise<void> {
    if (next === this.active) return;
    const runtime = this.active.controller.runtime();
    if (runtime.runActive || runtime.compactionActive) {
      throw new Error("当前有运行或排队中的消息，结束后再切换目标。");
    }
    const previous = this.active;
    this.active = next;
    try {
      await next.activate();
    } catch (error) {
      this.active = previous;
      throw error;
    }
  }
}
