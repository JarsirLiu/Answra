import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * answra-file:// 的边界单测：只验证 URL → 相对路径 → WorkspaceService.resolve
 * 这一段，net.fetch 用假的，磁盘上放一个真实目录让 resolve 跑真逻辑。
 *
 * 重点是编码后的穿越：URL 解析器会把裸 `..` 规范化掉，但 `%2e%2e` 会原样留在
 * pathname 里，只有 decode 之后交给 resolve 才能拦住。这条一旦被「简化」成
 * 直接拿 pathname 拼路径，防线就没了。
 */

interface HandlerRequest {
  readonly url: string;
}

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (request: HandlerRequest) => Promise<Response>>(),
  fetch: vi.fn(async (url: string) => new Response(`fetched:${url}`, { status: 200 })),
}));

vi.mock("electron", () => ({
  protocol: {
    handle: (scheme: string, handler: (request: HandlerRequest) => Promise<Response>) => {
      electron.handlers.set(scheme, handler);
    },
  },
  net: { fetch: electron.fetch },
}));

import { registerWorkspaceFileProtocol } from "../src/main/workspace/fileProtocol";
import { ANSWMRA_FILE_SCHEME } from "../src/main/workspace/scheme";
import { WorkspaceService } from "../src/main/workspace/workspaceService";

describe("workspace file protocol", () => {
  let root: string;
  let configDir: string;
  let service: WorkspaceService;

  beforeEach(async () => {
    electron.handlers.clear();
    electron.fetch.mockClear();
    root = await mkdtemp(path.join(tmpdir(), "answra-protocol-root-"));
    configDir = await mkdtemp(path.join(tmpdir(), "answra-protocol-config-"));
    service = new WorkspaceService({
      configDir,
      watchFactory: async () => ({ unsubscribe: async () => undefined }),
    });
    await service.setRoot(root);
    registerWorkspaceFileProtocol(service);
  });

  afterEach(async () => {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  });

  function handle(url: string): Promise<Response> {
    const handler = electron.handlers.get(ANSWMRA_FILE_SCHEME);
    if (!handler) throw new Error("answra-file handler was not registered");
    return handler({ url });
  }

  function expectedUrl(relative: string): string {
    return pathToFileURL(path.join(root, ...relative.split("/"))).toString();
  }

  it("registers a handler for the workspace scheme", () => {
    expect(electron.handlers.has(ANSWMRA_FILE_SCHEME)).toBe(true);
  });

  it("serves a file relative to the workspace root", async () => {
    await writeFile(path.join(root, "note.md"), "# hi", "utf8");

    const response = await handle("answra-file:///note.md");

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(`fetched:${expectedUrl("note.md")}`);
    expect(electron.fetch).toHaveBeenCalledWith(expectedUrl("note.md"));
  });

  it("decodes percent-escaped file names before resolving", async () => {
    const response = await handle("answra-file:///docs/%E8%AF%B4%E6%98%8E%20v2.md");

    expect(response.status).toBe(200);
    expect(electron.fetch).toHaveBeenCalledWith(expectedUrl("docs/说明 v2.md"));
  });

  it("ignores the URL host instead of treating it as a path or share", async () => {
    const response = await handle("answra-file://evil.example/note.md");

    expect(response.status).toBe(200);
    expect(electron.fetch).toHaveBeenCalledWith(expectedUrl("note.md"));
  });

  it.each([
    ["encoded separators", "answra-file:///%2e%2e%2f%2e%2e%2fsecret.txt"],
    ["encoded backslashes", "answra-file:///..%5C..%5Csecret.txt"],
    ["windows drive path", "answra-file:///C%3A/Windows/win.ini"],
    ["home shorthand", "answra-file:///~/.ssh/id_rsa"],
  ])("rejects traversal via %s without touching the filesystem", async (_label, url) => {
    const response = await handle(url);

    expect(response.status).toBe(404);
    expect(electron.fetch).not.toHaveBeenCalled();
  });

  it("serves the root-relative target when the URL parser collapses dot segments", async () => {
    // 这里的关键是分层：URL 解析器自己就把 %2E%2E 当作 `..` 规范化掉，
    // 所以 handler 拿到的已经是 /readme.md，越界根本不会发生。
    const response = await handle("answra-file:///docs/%2E%2E/readme.md");

    expect(response.status).toBe(200);
    expect(electron.fetch).toHaveBeenCalledWith(expectedUrl("readme.md"));
  });

  it("rejects any dot segment that survives URL normalization", async () => {
    // %2F 不被 URL 解码，`docs/../readme.md` 只能等 decodeURIComponent 之后可见；
    // resolve 对 `..` 是整段拒绝，不做好坏归一，所以即使结果仍在根内也返回 404。
    const response = await handle("answra-file:///docs%2F%2E%2E%2Freadme.md");

    expect(response.status).toBe(404);
    expect(electron.fetch).not.toHaveBeenCalled();
  });

  it("returns 404 instead of throwing on a malformed percent escape", async () => {
    const response = await handle("answra-file:///broken%E0%A4%A");

    expect(response.status).toBe(404);
    expect(electron.fetch).not.toHaveBeenCalled();
  });

  it("returns 404 when no workspace root is selected", async () => {
    service = new WorkspaceService({
      configDir,
      watchFactory: async () => ({ unsubscribe: async () => undefined }),
    });
    electron.handlers.clear();
    registerWorkspaceFileProtocol(service);

    const response = await handle("answra-file:///note.md");

    expect(response.status).toBe(404);
    expect(electron.fetch).not.toHaveBeenCalled();
  });
});
