/** 远程 controller 的本地非 secret 状态：只记住每个 host 最后打开的会话。 */
import path from "node:path";
import { resolveDefaultConfigDir } from "@answra/config";
import { readProtectedJson, writeProtectedJson } from "../credentials/jsonFile";

const FILE_VERSION = 1;

export interface RemoteControllerStateStore {
  readLastConversation(hostId: string): Promise<string | undefined>;
  writeLastConversation(hostId: string, conversationId: string): Promise<void>;
}

interface StateFile {
  readonly version: typeof FILE_VERSION;
  readonly lastConversations: Readonly<Record<string, string>>;
}

export function createFileRemoteControllerStateStore(
  filePath: string = defaultRemoteControllerStatePath(),
): RemoteControllerStateStore {
  return {
    async readLastConversation(hostId) {
      return (await load(filePath)).lastConversations[hostId];
    },
    async writeLastConversation(hostId, conversationId) {
      const state = await load(filePath);
      await writeProtectedJson(filePath, {
        version: FILE_VERSION,
        lastConversations: { ...state.lastConversations, [hostId]: conversationId },
      });
    },
  };
}

export function defaultRemoteControllerStatePath(): string {
  return path.join(resolveDefaultConfigDir(), "remote", "controller-state.json");
}

async function load(filePath: string): Promise<StateFile> {
  return parseState(await readProtectedJson(filePath));
}

function parseState(value: unknown): StateFile {
  if (value === null) return { version: FILE_VERSION, lastConversations: {} };
  if (!isRecord(value) || value.version !== FILE_VERSION) {
    throw new Error("远程 controller 状态文件格式无效。");
  }
  const lastConversations = value.lastConversations;
  if (!isRecord(lastConversations)) {
    throw new Error("远程 controller 状态文件格式无效。");
  }
  const parsed: Record<string, string> = {};
  for (const [hostId, conversationId] of Object.entries(lastConversations)) {
    if (hostId === "" || typeof conversationId !== "string" || conversationId === "") {
      throw new Error("远程 controller 状态文件格式无效。");
    }
    parsed[hostId] = conversationId;
  }
  return { version: FILE_VERSION, lastConversations: parsed };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
