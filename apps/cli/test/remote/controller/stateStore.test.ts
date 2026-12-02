import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileRemoteControllerStateStore } from "../../../src/remote/controller/stateStore";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
  directories.length = 0;
});

async function createFilePath(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "answra-controller-state-"));
  directories.push(directory);
  return path.join(directory, "remote", "controller-state.json");
}

describe("remote controller state store", () => {
  it("remembers the last conversation per host across reloads", async () => {
    const filePath = await createFilePath();
    const store = createFileRemoteControllerStateStore(filePath);

    await expect(store.readLastConversation("host-1")).resolves.toBeUndefined();
    await store.writeLastConversation("host-1", "conversation-1");
    await store.writeLastConversation("host-2", "conversation-2");
    await store.writeLastConversation("host-1", "conversation-3");

    const reloaded = createFileRemoteControllerStateStore(filePath);
    await expect(reloaded.readLastConversation("host-1")).resolves.toBe("conversation-3");
    await expect(reloaded.readLastConversation("host-2")).resolves.toBe("conversation-2");
  });

  it("rejects an unknown file version instead of guessing", async () => {
    const filePath = await createFilePath();
    const store = createFileRemoteControllerStateStore(filePath);
    await store.writeLastConversation("host-1", "conversation-1");
    await writeFile(filePath, JSON.stringify({ version: 2, lastConversations: {} }), "utf8");

    await expect(
      createFileRemoteControllerStateStore(filePath).readLastConversation("host-1"),
    ).rejects.toThrow("远程 controller 状态文件格式无效。");
  });
});
