/**
 * 桌宠窗口测试夹具：模拟 main 推来的场景/增量/气泡，并记录 pet 窗口发出的动作。
 * 单元（jsdom）与排版（真实 Chromium）两组用例共用，保证两边观察的是同一条桥接契约。
 */
import type {
  DesktopBridge,
  PetActorDelta,
  PetActorView,
  PetOverlayView,
  PetScene,
  PetSpeech,
} from "@answra/shared";
import { act } from "@testing-library/react";
import { vi } from "vitest";

export function petTestActor(
  actorId: string,
  mode: PetActorView["mode"],
  label: string,
  state: PetActorView["state"],
  options: { conversationCount?: number; revision?: number } = {},
): PetActorView {
  return {
    actorId,
    mode,
    label,
    state,
    conversationCount: options.conversationCount ?? 1,
    revision: options.revision ?? 1,
  };
}

export function createPetWindowHarness() {
  let sceneListener: ((scene: PetScene) => void) | undefined;
  let actorListener: ((delta: PetActorDelta) => void) | undefined;
  let speechListener: ((speech: PetSpeech) => void) | undefined;
  let overlayListener: ((view: PetOverlayView) => void) | undefined;
  const bridge = {
    onPetScene: vi.fn((next: (scene: PetScene) => void) => {
      sceneListener = next;
      return () => {
        sceneListener = undefined;
      };
    }),
    onPetActor: vi.fn((next: (delta: PetActorDelta) => void) => {
      actorListener = next;
      return () => {
        actorListener = undefined;
      };
    }),
    onPetSpeech: vi.fn((next: (speech: PetSpeech) => void) => {
      speechListener = next;
      return () => {
        speechListener = undefined;
      };
    }),
    onPetOverlayView: vi.fn((next: (view: PetOverlayView) => void) => {
      overlayListener = next;
      return () => {
        overlayListener = undefined;
      };
    }),
    requestPetState: vi.fn(),
    requestPetOverlayState: vi.fn(),
    setPetDragging: vi.fn(),
    setPetPassthrough: vi.fn(),
    sendPetAction: vi.fn(),
    sendPetOverlayAction: vi.fn(),
    dismissPetOverlay: vi.fn(),
  } as unknown as DesktopBridge;

  return {
    bridge,
    pushFullScene(next: PetScene) {
      act(() => sceneListener?.(next));
    },
    pushActor(delta: PetActorDelta) {
      act(() => actorListener?.(delta));
    },
    pushSpeech(speech: PetSpeech) {
      act(() => speechListener?.(speech));
    },
    pushOverlayView(view: PetOverlayView) {
      act(() => overlayListener?.(view));
    },
  };
}
