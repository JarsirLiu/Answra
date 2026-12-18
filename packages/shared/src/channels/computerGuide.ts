import type { ComputerGuideState } from "../schema/computer";

/** computer guide 是 main → 专用 overlay renderer 的临时场景推送。 */
export const ComputerGuideChannels = {
  SceneChanged: "answra:computer-guide:scene-changed",
} as const;

export interface ComputerGuideChannelMap {
  [ComputerGuideChannels.SceneChanged]: {
    request: undefined;
    response: ComputerGuideState | null;
  };
}
