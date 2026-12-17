import type { PetScene } from "@answra/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PetWindowApp } from "../src/pet/PetWindowApp";
import { PET_ENTRIES } from "../src/pet/petEntries";
import { createPetWindowHarness, petTestActor } from "./support/petWindowHarness";

function singleScene(): PetScene {
  return {
    layout: "single",
    primaryActorId: "conversation.general",
    actors: [petTestActor("conversation.general", "conversation", "通用助手", "idle")],
  };
}

describe("PetWindowApp", () => {
  it("requests the current scene and starts in passthrough mode", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);

    expect(harness.bridge.requestPetState).toHaveBeenCalledOnce();
    expect(harness.bridge.setPetPassthrough).toHaveBeenCalledWith(true);
    expect(harness.bridge.sendPetAction).not.toHaveBeenCalled();
  });

  it("renders the pushed state label and ignores stale per-actor revisions", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);

    harness.pushFullScene({
      ...singleScene(),
      actors: [
        petTestActor("conversation.general", "conversation", "通用助手", "thinking", {
          revision: 2,
        }),
      ],
    });
    expect(screen.getByRole("button", { name: /思考中/ })).toBeInTheDocument();

    harness.pushActor({
      actorId: "conversation.general",
      view: petTestActor("conversation.general", "conversation", "通用助手", "working", {
        revision: 1,
      }),
    });
    expect(screen.getByRole("button", { name: /思考中/ })).toBeInTheDocument();

    harness.pushActor({
      actorId: "conversation.general",
      view: petTestActor("conversation.general", "conversation", "通用助手", "working", {
        revision: 3,
      }),
    });
    expect(screen.getByRole("button", { name: /处理中/ })).toBeInTheDocument();
  });

  it("opens feature entries from the pet and the current conversation from the badge", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushFullScene({
      ...singleScene(),
      actors: [petTestActor("conversation.general", "conversation", "通用助手", "replying")],
    });

    fireEvent.click(screen.getByRole("button", { name: "打开当前对话" }));
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({ type: "chat" });

    fireEvent.click(screen.getByRole("button", { name: "打开功能入口" }));
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({ type: "entries" });

    fireEvent.click(screen.getByRole("button", { name: /回复中/ }));
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({ type: "entries" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "打开功能入口" }));
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({
      type: "menu",
      actorId: "conversation.general",
    });
  });

  it("drags the pet after the movement threshold and suppresses the trailing click", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushFullScene(singleScene());
    const pet = screen.getByRole("button", { name: "打开功能入口" });

    fireEvent.pointerDown(pet, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(pet, { pointerId: 1, clientX: 102, clientY: 100 });
    expect(harness.bridge.setPetDragging).not.toHaveBeenCalled();
    fireEvent.pointerUp(pet, { pointerId: 1, clientX: 102, clientY: 100 });
    fireEvent.click(pet);
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({ type: "entries" });

    fireEvent.pointerDown(pet, { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(pet, { pointerId: 2, clientX: 106, clientY: 100 });
    expect(harness.bridge.setPetDragging).toHaveBeenLastCalledWith(true);
    fireEvent.pointerUp(pet, { pointerId: 2, clientX: 106, clientY: 100 });
    expect(harness.bridge.setPetDragging).toHaveBeenLastCalledWith(false);

    fireEvent.click(pet);
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(1);

    // pointercancel 中断拖动时也要收口 main 的轮询，且余下 click 同样被抑制。
    fireEvent.pointerDown(pet, { button: 0, pointerId: 3, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(pet, { pointerId: 3, clientX: 106, clientY: 100 });
    fireEvent.pointerCancel(pet, { pointerId: 3 });
    expect(harness.bridge.setPetDragging).toHaveBeenLastCalledWith(false);
    fireEvent.click(pet);
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(1);

    // 窗口失去指针捕获（如切走应用）同样收口 main 的拖动轮询。
    fireEvent.pointerDown(pet, { button: 0, pointerId: 4, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(pet, { pointerId: 4, clientX: 106, clientY: 100 });
    fireEvent.lostPointerCapture(pet, { pointerId: 4 });
    expect(harness.bridge.setPetDragging).toHaveBeenLastCalledWith(false);
    fireEvent.click(pet);
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(1);
  });

  it("asks main to dismiss the overlay on Escape", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(harness.bridge.dismissPetOverlay).not.toHaveBeenCalled();

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(harness.bridge.dismissPetOverlay).toHaveBeenCalledOnce();
  });

  it("never turns a double click into a screenshot", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushFullScene(singleScene());
    const badge = screen.getByRole("button", { name: "打开当前对话" });
    const pet = screen.getByRole("button", { name: "打开功能入口" });
    const chip = screen.getByRole("button", { name: /待机/ });

    // 真实双击会先派发两次 click 再派发 dblclick。
    fireEvent.click(badge);
    fireEvent.click(badge);
    fireEvent.doubleClick(badge);
    fireEvent.click(pet);
    fireEvent.doubleClick(pet);
    fireEvent.click(chip);

    expect(harness.bridge.sendPetAction).not.toHaveBeenCalledWith({ type: "capture" });
    expect(harness.bridge.sendPetAction).toHaveBeenCalledTimes(4);
    for (const index of [1, 2]) {
      expect(harness.bridge.sendPetAction).toHaveBeenNthCalledWith(index, { type: "chat" });
    }
    for (const index of [3, 4]) {
      expect(harness.bridge.sendPetAction).toHaveBeenNthCalledWith(index, { type: "entries" });
    }
  });

  it("opens on the office overview and zooms into a room with only that zone's actors", () => {
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />);
    harness.pushFullScene({
      layout: "office",
      primaryActorId: "conversation.general",
      actors: [
        petTestActor("conversation.general", "conversation", "通用助手", "working", {
          conversationCount: 2,
        }),
        petTestActor("answer.screenshot", "exam", "截图答题", "idle"),
      ],
    });

    // 进入办公室先看办公区概览，每个 bot 的状态直接列在所属办公区卡片里。
    expect(screen.getByText("办公区概览")).toBeInTheDocument();
    expect(screen.getByText("通用助手")).toBeInTheDocument();
    expect(screen.getByText("截图答题")).toBeInTheDocument();
    expect(screen.getByText("面试办公区")).toBeInTheDocument();
    expect(screen.getByText("暂无助手")).toBeInTheDocument();
    // 办公室整块可交互，不再按角色包围盒做穿透。
    expect(harness.bridge.setPetPassthrough).toHaveBeenLastCalledWith(false);

    harness.pushSpeech({
      actorId: "conversation.general",
      text: "正在整理今天的记录",
      tone: "reply",
      final: true,
      revision: 1,
    });
    expect(screen.queryByText("正在整理今天的记录")).not.toBeInTheDocument();

    // 点办公区卡片放大到该办公区的特写，只显示这个区的 bot。
    fireEvent.click(screen.getByRole("button", { name: /对话办公区/ }));
    expect(screen.getByText("对话办公区")).toBeInTheDocument();
    expect(screen.getByText("通用助手")).toBeInTheDocument();
    expect(screen.queryByText("截图答题")).not.toBeInTheDocument();
    expect(screen.getAllByText("空闲工位")).toHaveLength(2);
    expect(screen.getByText("正在整理今天的记录")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /通用助手/ }));
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({
      type: "focus",
      actorId: "conversation.general",
    });

    // 返回概览后再进入另一个办公区，看到的是那个区的 bot。
    fireEvent.click(screen.getByRole("button", { name: /办公区概览/ }));
    expect(screen.getByText("办公区概览")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /答题办公区/ }));
    expect(screen.getByText("截图答题")).toBeInTheDocument();
    expect(screen.queryByText("通用助手")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(harness.bridge.sendPetAction).toHaveBeenLastCalledWith({
      type: "layout",
      layout: "single",
    });
  });

  it("keeps the five feature entries in product order with one action each", () => {
    expect(PET_ENTRIES.map((entry) => entry.label)).toEqual([
      "对话",
      "答题",
      "面试",
      "浏览器",
      "设置",
    ]);
  });
});
