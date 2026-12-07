import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RunCommandToolCall } from "../src/components/tool-call/renderers/runCommand";
import { expand, toolPart } from "./support/toolCallFixtures";

describe("RunCommand tool call renderer", () => {
  it("strips the model-facing exit status and renders one Shell panel", () => {
    const { container } = render(
      <RunCommandToolCall
        part={toolPart(
          "RunCommand",
          { command: "npm test", workdir: "packages/ui" },
          "Exit code: 0\nhello\nwarn",
        )}
      />,
    );

    expect(screen.getByText("npm test")).toBeInTheDocument();
    expect(screen.queryByText("packages/ui")).toBeNull();
    expect(screen.queryByText("完成")).toBeNull();
    expect(screen.queryByText("Shell")).toBeNull();
    expect(screen.queryByText(/Exit code/)).toBeNull();

    expand(/ran/);
    expect(screen.getByText("Shell")).toBeInTheDocument();
    expect(screen.queryByText(/Exit code/)).toBeNull();
    expect(container.querySelector("[data-tool-panel]")?.textContent).toContain("Shell");
    expect(container.querySelector("pre")).toHaveAttribute("data-wrap", "false");
    expect(container.querySelector("pre")?.textContent).toBe("$ npm test\nhello\nwarn");
  });

  it("renders a RunCommand session continuation with stdin and output", () => {
    const { container } = render(
      <RunCommandToolCall
        part={toolPart(
          "RunCommand",
          { sessionId: "shell-1", chars: "y\n" },
          {
            kind: "session",
            snapshot: {
              status: "completed",
              sessionId: "shell-1",
              stdout: "done\n",
              stderr: "",
              exitCode: 0,
            },
          },
        )}
      />,
    );

    expect(screen.getByText("session shell-1")).toBeInTheDocument();
    expand(/ran/);
    expect(container.querySelector("pre")?.textContent).toBe("session shell-1 <- y\ndone");
  });

  it("labels an active RunCommand as running and pulses the command line", () => {
    render(
      <RunCommandToolCall
        part={toolPart("RunCommand", { command: "npm test" }, undefined, "running")}
      />,
    );

    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.queryByText("运行中")).toBeNull();
    expect(screen.getByText("npm test")).toHaveAttribute("data-running", "true");
  });

  it("keeps the failure label for a failed RunCommand", () => {
    render(
      <RunCommandToolCall
        part={toolPart("RunCommand", { command: "npm test" }, undefined, "failed", "exit 1")}
      />,
    );

    expect(screen.getByText("ran")).toBeInTheDocument();
    expect(screen.getByText("失败")).toBeInTheDocument();
  });

  it("keeps a RunCommand with no stream output to the command line", () => {
    const { container } = render(
      <RunCommandToolCall
        part={toolPart(
          "RunCommand",
          { command: "dir" },
          "Command completed successfully with no output.\nExit code: 0",
        )}
      />,
    );

    expand(/ran/);
    expect(screen.queryByText(/Exit code/)).toBeNull();
    expect(container.querySelector("pre")?.textContent).toBe("$ dir");
  });
});
