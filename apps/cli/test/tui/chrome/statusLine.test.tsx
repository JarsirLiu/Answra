import type { ContextUsage } from "@answra/shared";
import { render } from "ink";
import { describe, expect, it } from "vitest";
import { StatusLine } from "../../../src/tui/chrome/StatusLine";
import { CursorProbeStdin, CursorProbeStdout, nextFrame } from "../tuiTestHarness";

const USAGE = {
  contextWindow: 256_000,
  usedTokens: 45_000,
  source: "provider" as const,
  updatedAt: "2026-11-16T00:00:00.000Z",
};

async function renderStatusLine(
  model: string,
  contextUsage: ContextUsage = USAGE,
  reasoning?: string,
  workspaceRoot = "D:\\codespace\\exam-assistant\\apps\\cli",
) {
  const stdout = new CursorProbeStdout();
  const instance = render(
    <StatusLine
      botName="coding.engineer"
      contextUsage={contextUsage}
      model={model}
      phase="idle"
      reasoning={reasoning}
      workspaceRoot={workspaceRoot}
    />,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: new CursorProbeStdin() as unknown as NodeJS.ReadStream,
      exitOnCtrlC: false,
      patchConsole: false,
      // Ink 在 CI 下把 interactive 强制为 false，非交互分支不写正文帧；
      // 这里用假 stdout 抓帧，必须显式打开交互渲染，否则 CI 上拿到空字符串。
      interactive: true,
    },
  );
  await nextFrame();
  await instance.waitUntilRenderFlush();
  const frame = stdout.chunks.join("");
  instance.unmount();
  return frame;
}

describe("status line", () => {
  it("shows the concrete context token pair instead of a percentage", async () => {
    const frame = await renderStatusLine("deepseek-v4.1-flash-1017");

    expect(frame).toContain("ctx 45k/256k");
    expect(frame).not.toContain("21%");
    expect(frame).toContain("idle");
  });

  it("keeps the context token pair when the model name is too long", async () => {
    const frame = await renderStatusLine("m".repeat(200));

    expect(frame).toContain("ctx 45k/256k");
    expect(frame).toContain("idle");
  });

  it("shows the post-compaction estimate but hides the pre-request estimate", async () => {
    const compacted = await renderStatusLine("model", { ...USAGE, source: "compaction" });
    const estimated = await renderStatusLine("model", { ...USAGE, source: "estimate" });

    expect(compacted).toContain("ctx 45k/256k");
    expect(estimated).not.toContain("ctx 45k/256k");
  });

  it("appends the effective reasoning level after the model name", async () => {
    const frame = await renderStatusLine("m1", USAGE, "高", "app");

    expect(frame).toContain("coding.engineer · m1 · 高");
  });

  it("omits the reasoning segment when no level is in effect", async () => {
    const frame = await renderStatusLine("m1", USAGE, undefined, "app");

    expect(frame).toContain("coding.engineer · m1");
    expect(frame).not.toContain("· 高");
  });
});
