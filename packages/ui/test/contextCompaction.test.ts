import type { ContextCompactionStatus } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { contextCompactionLabel } from "../src/app/contextCompaction";

const STARTED: ContextCompactionStatus = {
  state: "started",
  trigger: "auto",
  reason: "threshold",
  estimatedTokens: 218_000,
  measuredTokens: 91_000,
  triggerTokens: 216_000,
  startedAt: "2026-12-03T00:00:00.000Z",
  updatedAt: "2026-12-03T00:00:00.000Z",
};

describe("contextCompactionLabel", () => {
  it("explains the automatic trigger with estimate, measurement and threshold", () => {
    expect(contextCompactionLabel(STARTED)).toBe(
      "开始自动压缩上下文（估算 218k / 实报 91k / 阈值 216k）…",
    );
  });

  it("distinguishes provider overflow from the automatic threshold", () => {
    expect(contextCompactionLabel({ ...STARTED, reason: "provider-overflow" })).toBe(
      "上下文超出 provider 限制，开始压缩（估算 218k / 实报 91k / 阈值 216k）…",
    );
  });

  it("keeps the legacy label when the status has no token detail", () => {
    expect(
      contextCompactionLabel({
        state: "started",
        trigger: "auto",
        startedAt: STARTED.startedAt,
        updatedAt: STARTED.updatedAt,
      }),
    ).toBe("开始自动压缩上下文…");
    expect(
      contextCompactionLabel({
        state: "started",
        trigger: "manual",
        startedAt: STARTED.startedAt,
        updatedAt: STARTED.updatedAt,
      }),
    ).toBe("开始压缩上下文…");
  });
});
