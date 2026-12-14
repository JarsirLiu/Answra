import type { PetState } from "@answra/shared";
import { useEffect, useState } from "react";
import { PET_FRAMES } from "./frames";
import "./PetWindow.css";

function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

interface PetStageProps {
  state: PetState;
}

/**
 * 形象层：把状态映射成一组帧并按各自的时长循环，不做任何状态判断。
 * 帧图是装饰性的 —— 状态由旁边的状态气泡与预览文案朗读，图片本身不重复播报。
 * 多帧全部叠在同一个盒子里切 `opacity`，避免换 `src` 造成的解码闪烁。
 */
export function PetStage({ state }: PetStageProps) {
  const { durations, frames } = PET_FRAMES[state];
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
    if (frames.length < 2 || prefersReducedMotion()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = 0;
    const schedule = () => {
      timer = setTimeout(() => {
        current = (current + 1) % frames.length;
        setIndex(current);
        schedule();
      }, durations[current]);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [frames, durations]);

  return (
    <span className="pet-character">
      {frames.map((src, frameIndex) => (
        <img
          alt=""
          className="pet-frame"
          data-active={frameIndex === index}
          draggable={false}
          key={src}
          src={src}
        />
      ))}
    </span>
  );
}
