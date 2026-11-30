import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { runBrowserJs } from "../../src/browser/sandbox/browserJsRunner";
import { createFakeBrowserExecutionPort } from "../../src/browser/testing/fakeBrowserExecutionPort";

/** worker.ts 只导出函数；测试入口负责调用它，和 desktop 的 browserJsWorker.ts 对齐。 */
const WORKER_SOURCE = fileURLToPath(
  new URL("../../src/browser/sandbox/worker.ts", import.meta.url),
);
let workerEntry: string;

beforeAll(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "answra-browser-sandbox-"));
  workerEntry = path.join(directory, "entry.mjs");
  await fs.writeFile(
    workerEntry,
    `import { runBrowserJsWorker } from "${pathToFileURL(WORKER_SOURCE).href}";\nrunBrowserJsWorker();\n`,
    "utf8",
  );
});

function signal(): AbortSignal {
  return new AbortController().signal;
}

async function setup() {
  const port = createFakeBrowserExecutionPort();
  await port.openTab("https://example.com/");
  return port;
}

describe("browser JS sandbox", () => {
  it("does not expose Node globals or dynamic code generation to model scripts", async () => {
    const port = await setup();
    const result = await runBrowserJs({
      port,
      workerPath: workerEntry,
      signal: signal(),
      code: [
        "return [",
        "  typeof require, typeof process, typeof fetch, typeof Buffer,",
        '  (() => { try { Function("return 1")(); return "function-escaped"; } catch { return "function-blocked"; } })(),',
        '  (() => { try { eval("1"); return "eval-escaped"; } catch { return "eval-blocked"; } })()',
        '].join(",");',
      ].join("\n"),
    });
    expect(result.text).toBe(
      "undefined,undefined,undefined,undefined,function-blocked,eval-blocked",
    );
  });

  it("provides bounded timers so model scripts can wait without a ReferenceError", async () => {
    const port = await setup();
    const result = await runBrowserJs({
      port,
      workerPath: workerEntry,
      signal: signal(),
      code: [
        "await new Promise((resolve) => setTimeout(resolve, 10));",
        'return [typeof setTimeout, typeof clearTimeout, typeof setInterval, typeof clearInterval].join(",");',
      ].join("\n"),
    });
    expect(result.text).toBe("function,function,function,function");
  });

  it("uses the last helper result as output when the script has no return", async () => {
    const port = await setup();
    const result = await runBrowserJs({
      port,
      workerPath: workerEntry,
      signal: signal(),
      code: ["await browser.tabs();", 'await browser.evaluate("document.title");'].join("\n"),
    });
    expect(result.text).toContain("document.title");
  });

  it("gives a non-empty fallback when the script produces no observable output", async () => {
    const port = await setup();
    const result = await runBrowserJs({
      port,
      workerPath: workerEntry,
      signal: signal(),
      code: "const x = 1;",
    });
    expect(result.text).toBe("(脚本已执行，没有可显示的输出)");
  });

  it("hard-stops a synchronous infinite loop", async () => {
    const port = await setup();
    await expect(
      runBrowserJs({
        port,
        workerPath: workerEntry,
        signal: signal(),
        code: "while (true) {}",
      }),
    ).rejects.toThrow(/timed out|timedout/i);
  }, 15_000);

  it("rejects helper methods outside the injected surface", async () => {
    const port = await setup();
    await expect(
      runBrowserJs({
        port,
        workerPath: workerEntry,
        signal: signal(),
        code: "await browser.nope();",
      }),
    ).rejects.toThrow(/not a function/);
  });

  it("maps the helper surface to the port and collects screenshots", async () => {
    const port = await setup();
    const result = await runBrowserJs({
      port,
      workerPath: workerEntry,
      signal: signal(),
      code: [
        "const tabs = await browser.tabs();",
        "const id = tabs[0].tabId;",
        'await browser.evaluate("document.title", id);',
        "await browser.screenshot(id);",
        "return id;",
      ].join("\n"),
    });
    expect(result.text).toBe("tab_fake-1");
    expect(result.images).toHaveLength(1);
    expect(port.actions).toMatchObject([{ kind: "evaluate", script: "document.title" }]);
  });
});
