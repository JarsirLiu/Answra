import { describe, expect, it } from "vitest";
import {
  assertHandoffTask,
  decideHandoff,
  handoffErrorText,
  MAX_HANDOFF_TASK_CHARS,
  normalizeHandoff,
} from "../../../src/core/team/handoff";

describe("handoff policy", () => {
  it("normalizes surrounding whitespace", () => {
    expect(normalizeHandoff({ toAgentId: " intake ", task: " 整理 " })).toEqual({
      toAgentId: "intake",
      task: "整理",
    });
  });

  it("returns stable codes for invalid proposals", () => {
    expect(decideHandoff("general", { toAgentId: "  ", task: "t" })).toEqual({
      ok: false,
      code: "handoff-target-invalid",
    });
    expect(decideHandoff("general", { toAgentId: " general ", task: "t" })).toEqual({
      ok: false,
      code: "handoff-self",
    });
    expect(decideHandoff("general", { toAgentId: "intake", task: "   " })).toEqual({
      ok: false,
      code: "handoff-task-invalid",
    });
    expect(
      decideHandoff("general", {
        toAgentId: "intake",
        task: "x".repeat(MAX_HANDOFF_TASK_CHARS + 1),
      }),
    ).toEqual({ ok: false, code: "handoff-task-invalid" });
  });

  it("accepts a valid proposal and maps each code to user text", () => {
    expect(decideHandoff("general", { toAgentId: " intake ", task: " 整理 " })).toEqual({
      ok: true,
      toAgentId: "intake",
      task: "整理",
    });
    expect(handoffErrorText("handoff-target-invalid")).toBe("交接目标不能为空");
    expect(handoffErrorText("handoff-self")).toBe("交接目标不能是当前 Bot");
    expect(handoffErrorText("handoff-task-invalid")).toBe("交接内容无效或过长");
  });

  it("keeps the storage guard aligned with the policy limit", () => {
    expect(() => assertHandoffTask(" ")).toThrow("交接内容无效或过长");
    expect(() => assertHandoffTask("x".repeat(MAX_HANDOFF_TASK_CHARS + 1))).toThrow(
      "交接内容无效或过长",
    );
    expect(() => assertHandoffTask("正常任务")).not.toThrow();
  });
});
