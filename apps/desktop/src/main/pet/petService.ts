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
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { app } from "electron";
import { createActorRegistry } from "./actorRegistry";
import { resolvePetAction } from "./petActionRouter";
import { showPetMenu } from "./petMenu";
import { createPetOverlayController } from "./petOverlayController";
import { createPetSpeechRelay } from "./petSpeechRelay";
import { createPetStateStore, type PetPosition } from "./petStateStore";
import { createPetWindowController, type PetWindowControllerHost } from "./petWindowController";

export interface PetServiceHost
  extends Omit<PetWindowControllerHost, "readPosition" | "writePosition" | "overlay"> {
  /** 把白名单动作转发回主窗口 renderer。 */
  forwardAction: (action: PetAction) => void;
  statePath: () => string;
}

/**
 * 桌宠的主进程组合根：只接注册表、窗口、设置与场景，不持有 actor 数据结构，
 * 也不实现场景规则（分别在 `actorRegistry` 与 `petScene`）。
 */
export function createPetService(host: PetServiceHost) {
  const store = createPetStateStore(host.statePath);
  const registry = createActorRegistry();
  const settingsListeners = new Set<(settings: PetSettings) => void>();
  let settings = store.read();
  let layout: PetLayout = "single";
  let primaryActorId = "";
  let scene: PetScene = buildPetScene([], { layout, primaryActorId });

  const overlay = createPetOverlayController({
    registerWindowSurface: host.registerWindowSurface,
    prepareWindowToShow: host.prepareWindowToShow,
  });
  const controller = createPetWindowController({
    registerWindowSurface: host.registerWindowSurface,
    prepareWindowToShow: host.prepareWindowToShow,
    readPosition: () => store.read().position,
    writePosition: (position: PetPosition) => store.writePosition(position),
    overlay,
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
    if (!enabled) overlay.close();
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

  function dismissOverlay(): void {
    controller.dismissEntries();
  }

  function handleAction(action: PetAction): void {
    const resolution = resolvePetAction(action, (actorId) => registry.has(actorId));
    if (resolution.kind === "ignore") return;
    if (resolution.kind === "entries") {
      controller.toggleEntries();
      return;
    }
    // 其余动作都离开入口态：单击入口、右键菜单、Esc 由 main 只改一次状态。
    dismissOverlay();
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
    }
  }

  function handlePetOverlayReady(): void {
    overlay.handleReady();
  }

  function isPetOverlayFromSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return overlay.isFromSender(event);
  }

  function init(): void {
    controller.setEnabled(settings.enabled);
    refreshScene();
  }

  return {
    controller,
    dismissOverlay,
    handlePetOverlayReady,
    isPetOverlayFromSender,
    overlay,
    getSettings,
    handleAction,
    init,
    release,
    report,
    setDragging: (active: boolean) => controller.setDragging(active),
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
