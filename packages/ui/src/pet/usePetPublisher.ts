import type { AgentConnectionState, DesktopBridge, PetState } from "@answra/shared";
import { useEffect } from "react";
import type { ConversationActivity } from "../session/activityFacts";
import { derivePetState } from "./petView";
import { usePetPresentation } from "./usePetPresentation";

export interface PetPublisherOptions {
  /** 开关关闭时不上报，也不创建窗口。 */
  enabled: boolean;
  connection?: AgentConnectionState | undefined;
  /** 已聚合成主 actor 的活动事实；桌宠不自己挑 actor。 */
  activity?: ConversationActivity | undefined;
}

/** 主窗口 renderer 是桌宠状态的唯一派生与发布处。 */
export function usePetPublisher(
  bridge: DesktopBridge | undefined,
  options: PetPublisherOptions,
): PetState {
  const derived = derivePetState(options.connection, options.activity);
  const display = usePetPresentation(derived);

  useEffect(() => {
    if (!options.enabled) return;
    bridge?.publishPetState?.(display);
  }, [bridge, options.enabled, display]);

  return display;
}
