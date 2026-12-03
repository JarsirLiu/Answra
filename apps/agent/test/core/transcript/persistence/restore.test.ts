import { describe, expect, it } from "vitest";
import { restoreContextState } from "../../../../src/core/transcript/persistence/restore";

const CREATED_AT = "2026-12-03T00:00:00.000Z";

describe("restoreContextState", () => {
  it("drops an anchor written before coveredMessages existed", () => {
    const state = restoreContextState({
      checkpoints: [],
      usageAnchor: { inputTokens: 900, estimatedTokens: 100, createdAt: CREATED_AT },
    });

    expect(state.usageAnchor).toBeUndefined();
  });

  it("keeps an anchor with its message boundary", () => {
    const anchor = {
      inputTokens: 900,
      estimatedTokens: 100,
      coveredMessages: 1,
      createdAt: CREATED_AT,
    };

    expect(restoreContextState({ checkpoints: [], usageAnchor: anchor }).usageAnchor).toEqual(
      anchor,
    );
  });
});
