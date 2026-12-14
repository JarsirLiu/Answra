// 由 scripts/pet-assets/process.mjs 生成，请勿手改。
import type { PetState } from "@answra/shared";
import done0 from "./done-0.png?url";
import error0 from "./error-0.png?url";
import error1 from "./error-1.png?url";
import idle0 from "./idle-0.png?url";
import idle1 from "./idle-1.png?url";
import listening0 from "./listening-0.png?url";
import listening1 from "./listening-1.png?url";
import offline0 from "./offline-0.png?url";
import offline1 from "./offline-1.png?url";
import replying0 from "./replying-0.png?url";
import replying1 from "./replying-1.png?url";
import replying2 from "./replying-2.png?url";
import speaking0 from "./speaking-0.png?url";
import speaking1 from "./speaking-1.png?url";
import speaking2 from "./speaking-2.png?url";
import thinking0 from "./thinking-0.png?url";
import waiting0 from "./waiting-0.png?url";
import working0 from "./working-0.png?url";
import working1 from "./working-1.png?url";

export interface PetFrameSet {
  /** 每帧显示时长（毫秒），与 `frames` 一一对应。 */
  readonly durations: readonly number[];
  readonly frames: readonly string[];
}

export const PET_FRAMES: Record<PetState, PetFrameSet> = {
  offline: { durations: [1100, 1100], frames: [offline0, offline1] },
  idle: { durations: [3200, 150], frames: [idle0, idle1] },
  listening: { durations: [2400, 150], frames: [listening0, listening1] },
  thinking: { durations: [2600], frames: [thinking0] },
  working: { durations: [220, 220], frames: [working0, working1] },
  replying: { durations: [260, 260, 260], frames: [replying0, replying1, replying2] },
  waiting: { durations: [700], frames: [waiting0] },
  done: { durations: [420], frames: [done0] },
  error: { durations: [900, 900], frames: [error0, error1] },
  speaking: { durations: [150, 150, 150], frames: [speaking0, speaking1, speaking2] },
};
