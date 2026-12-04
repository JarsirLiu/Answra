import { describe, expect, it } from "vitest";
import { toUserFacingFailure } from "../src/modelFailure";

describe("toUserFacingFailure", () => {
  it("falls back for non-error rejections instead of rendering undefined", () => {
    expect(toUserFacingFailure(undefined, "操作失败，请重试").message).toBe("操作失败，请重试");
    expect(toUserFacingFailure(null, "操作失败，请重试").message).toBe("操作失败，请重试");
    expect(toUserFacingFailure({ reason: "unknown" }, "操作失败，请重试").message).toBe(
      "操作失败，请重试",
    );
  });

  it("keeps a real error message and strips the IPC prefix", () => {
    const failure = toUserFacingFailure(
      new Error("Error invoking remote method 'send': Error: 真正的失败"),
      "兜底",
    );

    expect(failure.message).toBe("真正的失败");
  });
});
