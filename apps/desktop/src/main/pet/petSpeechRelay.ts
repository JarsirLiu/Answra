/**
 * 气泡文本的中继：主进程只负责按 actor 盖单调 `revision`，不解析文本、不改内容。
 *
 * 与 `actorRegistry` 分开：状态按工位聚合，气泡是点对点的短文本，不属于场景快照。
 */
import type { PetSpeech, PetSpeechDraft } from "@answra/shared";

export interface PetSpeechRelay {
  relay(draft: PetSpeechDraft): PetSpeech;
}

export function createPetSpeechRelay(forward: (speech: PetSpeech) => void): PetSpeechRelay {
  const revisions = new Map<string, number>();

  return {
    relay(draft) {
      const revision = (revisions.get(draft.actorId) ?? 0) + 1;
      revisions.set(draft.actorId, revision);
      const speech: PetSpeech = { ...draft, revision };
      forward(speech);
      return speech;
    },
  };
}
