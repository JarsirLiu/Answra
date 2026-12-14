import type { AgentConnectionState, DesktopBridge, PetState } from "@answra/shared";
import { useEffect } from "react";
import type { ConversationActivity } from "./petView";
import { derivePetState } from "./petView";
import { usePetPresentation } from "./usePetPresentation";

export interface PetPublisherOptions {
  /** 开关关闭时不上报，也不创建窗口。 */
  enabled: boolean;
  connection?: AgentConnectionState | undefined;
  activity?: ConversationActivity | undefined;
  listening?: boolean;
  speaking?: boolean;
}

/** 主窗口 renderer 是桌宠状态的唯一派生与发布处。 */
export function usePetPublisher(
  bridge: DesktopBridge | undefined,
  options: PetPublisherOptions,
): PetState {
  const derived = derivePetState(options);
  const display = usePetPresentation(derived);

  useEffect(() => {
    if (!options.enabled) return;
    bridge?.publishPetState?.(display);
  }, [bridge, options.enabled, display]);

  return display;
}
