import type { DesktopBridge, PetScene } from "@answra/shared";
import { useEffect, useReducer } from "react";
import { initialPetSceneState, reducePetScene } from "./sceneReducer";

const EMPTY_SCENE: PetScene = { layout: "single", primaryActorId: "", actors: [] };

/** 订阅 main 推来的场景快照与工位增量；渲染器不自行拼场景。 */
export function usePetScene(platform: DesktopBridge | undefined): PetScene {
  const [state, dispatch] = useReducer(reducePetScene, EMPTY_SCENE, initialPetSceneState);

  useEffect(() => {
    const subscribeScene = platform?.onPetScene;
    const subscribeActor = platform?.onPetActor;
    const unsubscribeScene = subscribeScene?.((scene) => {
      dispatch({ type: "scene", scene });
    });
    const unsubscribeActor = subscribeActor?.((delta) => {
      dispatch({ type: "actor", delta });
    });
    platform?.requestPetState?.();
    return () => {
      unsubscribeScene?.();
      unsubscribeActor?.();
    };
  }, [platform]);

  return state.scene;
}
