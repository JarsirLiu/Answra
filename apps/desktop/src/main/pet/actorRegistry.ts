/**
 * 桌宠工位注册表：只维护 `actorId → { view, conversations }` 与按 actor 的 revision。
 *
 * 这里不 import Electron、不碰窗口、不拼场景；主进程的窗口层只透传它给出的 view，
 * 因此可以脱离 Electron 单测。
 */
import {
  dominantPetState,
  type PetActorDelta,
  type PetActorReport,
  type PetActorView,
  type PetReleaseRequest,
  type PetState,
} from "@answra/shared";

interface ActorEntry {
  actorId: string;
  mode: PetActorReport["mode"];
  label: string;
  summary?: string;
  conversations: Map<string, PetState>;
  revision: number;
}

export interface ActorRegistry {
  /** 上报一个工位；返回盖好 revision 的视图。 */
  report(report: PetActorReport): PetActorView;
  /** 解除占用或下线工位；没有变化时返回 undefined（幂等）。 */
  release(request: PetReleaseRequest): PetActorDelta | undefined;
  /** 按注册顺序返回全部工位。 */
  snapshot(): readonly PetActorView[];
  has(actorId: string): boolean;
  conversationIds(actorId: string): readonly string[];
}

export function createActorRegistry(): ActorRegistry {
  const actors = new Map<string, ActorEntry>();

  function toView(entry: ActorEntry): PetActorView {
    return {
      actorId: entry.actorId,
      mode: entry.mode,
      label: entry.label,
      state: dominantPetState([...entry.conversations.values()]),
      ...(entry.summary === undefined ? {} : { summary: entry.summary }),
      conversationCount: entry.conversations.size,
      revision: entry.revision,
    };
  }

  return {
    report(report) {
      const entry = actors.get(report.actorId);
      if (entry === undefined) {
        const created: ActorEntry = {
          actorId: report.actorId,
          mode: report.mode,
          label: report.label,
          ...(report.summary === undefined ? {} : { summary: report.summary }),
          conversations: new Map(),
          revision: 0,
        };
        if (report.conversationId !== undefined) {
          created.conversations.set(report.conversationId, report.state);
        }
        created.revision = 1;
        actors.set(created.actorId, created);
        return toView(created);
      }
      entry.mode = report.mode;
      entry.label = report.label;
      entry.summary = report.summary;
      // 不带 conversationId 的 report 只更新状态，不清理占用：占用由 Release 显式解除，
      // 否则一次 idle 推送就可能把仍在跑的会话从注册表里抹掉。
      if (report.conversationId !== undefined) {
        entry.conversations.set(report.conversationId, report.state);
      }
      entry.revision += 1;
      return toView(entry);
    },

    release(request) {
      const entry = actors.get(request.actorId);
      if (entry === undefined) return undefined;
      if (request.conversationId === undefined) {
        actors.delete(request.actorId);
        return { actorId: request.actorId, view: null };
      }
      if (!entry.conversations.delete(request.conversationId)) return undefined;
      entry.revision += 1;
      return { actorId: entry.actorId, view: toView(entry) };
    },

    snapshot() {
      return [...actors.values()].map(toView);
    },

    has(actorId) {
      return actors.has(actorId);
    },

    conversationIds(actorId) {
      return [...(actors.get(actorId)?.conversations.keys() ?? [])];
    },
  };
}
