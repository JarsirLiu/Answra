import type {
  PetAction,
  PetActorReport,
  PetLayout,
  PetReleaseRequest,
  PetScene,
  PetSceneIntent,
  PetSettings,
  PetSpeechDraft,
} from "@answra/shared";
import { applyPetActorDelta, buildPetScene } from "@answra/shared";
import { app } from "electron";
import { createActorRegistry } from "./actorRegistry";
import { resolvePetAction } from "./petActionRouter";
import { showPetMenu } from "./petMenu";
import { createPetSpeechRelay } from "./petSpeechRelay";
import { createPetStateStore, type PetPosition } from "./petStateStore";
import { createPetWindowController, type PetWindowControllerHost } from "./petWindowController";

export interface PetServiceHost
  extends Omit<PetWindowControllerHost, "readPosition" | "writePosition"> {
  /** 把白名单动作转发回主窗口 renderer。 */
  forwardAction: (action: PetAction) => void;
  statePath: () => string;
  log?: (message: string, details?: unknown) => void;
}

/**
 * 桌宠的主进程组合根：只接注册表、窗口、设置与场景，不持有 actor 数据结构，
 * 也不实现场景规则（分别在 `actorRegistry` 与 `petScene`）。
 */
export function createPetService(host: PetServiceHost) {
  const store = createPetStateStore(host.statePath);
  const registry = createActorRegistry();
  const log = host.log ?? ((message, details) => console.warn(message, details));
  const settingsListeners = new Set<(settings: PetSettings) => void>();
  let settings = store.read();
  let layout: PetLayout = "single";
  let primaryActorId = "";
  let scene: PetScene = buildPetScene([], { layout, primaryActorId });

  const controller = createPetWindowController({
    registerWindowSurface: host.registerWindowSurface,
    prepareWindowToShow: host.prepareWindowToShow,
    log,
    readPosition: () => store.read().position,
    writePosition: (position: PetPosition) => store.writePosition(position),
  });
  // 气泡文本只做盖章转发；不进入场景快照，也不参与 actor 聚合。
  const speechRelay = createPetSpeechRelay((speech) => controller.setSpeech(speech));
  controller.setScene(scene);

  function getSettings(): PetSettings {
    return { enabled: settings.enabled };
  }

  function notifySettings(): void {
    const snapshot = getSettings();
    for (const listener of settingsListeners) listener(snapshot);
  }

  function setEnabled(enabled: boolean): PetSettings {
    if (settings.enabled === enabled) {
      controller.setEnabled(enabled);
      return getSettings();
    }
    settings = { enabled };
    store.writeEnabled(enabled);
    controller.setEnabled(enabled);
    notifySettings();
    return getSettings();
  }

  function refreshScene(): void {
    scene = buildPetScene(registry.snapshot(), { layout, primaryActorId });
    controller.setScene(scene);
  }

  function report(actor: PetActorReport): void {
    const view = registry.report(actor);
    scene = applyPetActorDelta(scene, { actorId: view.actorId, view });
    controller.setActor({ actorId: view.actorId, view });
  }

  function release(request: PetReleaseRequest): void {
    const delta = registry.release(request);
    if (delta === undefined) return;
    scene = applyPetActorDelta(scene, delta);
    controller.setActor(delta);
  }

  function setSceneIntent(intent: PetSceneIntent): void {
    primaryActorId = intent.primaryActorId;
    refreshScene();
  }

  function speak(draft: PetSpeechDraft): void {
    speechRelay.relay(draft);
  }

  function setLayout(next: PetLayout): void {
    if (layout === next) return;
    layout = next;
    controller.setLayout(next);
    refreshScene();
  }

  function showMenu(actorId?: string): void {
    const window = controller.getWindow();
    if (!window || window.isDestroyed()) return;
    const target = actorId ?? primaryActorId;
    showPetMenu(window, {
      hasTarget: target.length > 0,
      onFocus: () => host.forwardAction({ type: "focus", actorId: target }),
      onCapture: () => host.forwardAction({ type: "capture" }),
      onSettings: () => host.forwardAction({ type: "settings" }),
      onDisable: () => setEnabled(false),
      onQuit: () => app.quit(),
    });
  }

  function handleAction(action: PetAction): void {
    const resolution = resolvePetAction(action, (actorId) => registry.has(actorId));
    switch (resolution.kind) {
      case "forward":
        host.forwardAction(resolution.action);
        return;
      case "menu":
        showMenu(resolution.actorId);
        return;
      case "layout":
        setLayout(resolution.layout);
        return;
      case "ignore":
        return;
    }
  }

  function init(): void {
    controller.setEnabled(settings.enabled);
    refreshScene();
  }

  return {
    controller,
    getSettings,
    handleAction,
    init,
    release,
    report,
    setEnabled,
    setLayout,
    setSceneIntent,
    speak,
    subscribeSettings(listener: (settings: PetSettings) => void): () => void {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    },
  };
}
