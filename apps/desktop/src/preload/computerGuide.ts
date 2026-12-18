import type { ComputerGuideBridge } from "@answra/shared";
import { ComputerGuideChannels } from "@answra/shared/channels";
import { computerGuideStateSchema } from "@answra/shared/schema";
import { contextBridge, ipcRenderer } from "electron";

type SceneListener = Parameters<ComputerGuideBridge["onSceneChanged"]>[0];

let latestScene: Parameters<SceneListener>[0] = null;
const listeners = new Set<SceneListener>();

ipcRenderer.on(ComputerGuideChannels.SceneChanged, (_event, value: unknown) => {
  if (value === null) {
    latestScene = null;
  } else {
    const parsed = computerGuideStateSchema.safeParse(value);
    if (!parsed.success) {
      console.error("[computer-guide] rejected invalid scene payload", parsed.error.issues[0]);
      latestScene = null;
    } else {
      latestScene = parsed.data;
    }
  }

  for (const listener of listeners) listener(latestScene);
});

const bridge: ComputerGuideBridge = {
  onSceneChanged: (listener) => {
    listeners.add(listener);
    listener(latestScene);
    return () => listeners.delete(listener);
  },
};

contextBridge.exposeInMainWorld("answraComputerGuide", bridge);
