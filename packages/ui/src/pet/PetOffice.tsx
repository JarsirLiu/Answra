/**
 * 办公室根视图：办公区概览 ↔ 单个办公区特写的镜头切换。
 * 只持有临时视图状态；layout 仍归 main，场景与状态来自 PetWindowApp。
 */
import type { PetActorView, PetMode, PetSpeech } from "@answra/shared";
import { useState } from "react";
import { OfficeOverview } from "./office/OfficeOverview";
import { OfficeRoom } from "./office/OfficeRoom";
import { groupOfficeZones } from "./office/officeZones";

interface PetOfficeProps {
  actors: readonly PetActorView[];
  primaryActorId: string;
  speech: PetSpeech | undefined;
  onFocus: (actorId: string) => void;
  onMenu: (actorId: string) => void;
  onCollapse: () => void;
}

interface OfficeFocus {
  mode: PetMode;
  originX: number;
  originY: number;
}

const FALLBACK_ORIGIN_PERCENT = 50;
const MIN_ORIGIN_PERCENT = 8;
const MAX_ORIGIN_PERCENT = 92;

function clampPercent(value: number): number {
  return Math.min(MAX_ORIGIN_PERCENT, Math.max(MIN_ORIGIN_PERCENT, Math.round(value)));
}

/** 记录被点房间卡片在窗口里的中心点，作为镜头推近的缩放原点。 */
function originFromCard(element: HTMLElement): { originX: number; originY: number } {
  const card = element.getBoundingClientRect();
  const container = (element.closest(".pet-office") ?? element).getBoundingClientRect();
  if (container.width <= 0 || container.height <= 0) {
    return { originX: FALLBACK_ORIGIN_PERCENT, originY: FALLBACK_ORIGIN_PERCENT };
  }
  return {
    originX: clampPercent(((card.left + card.width / 2 - container.left) / container.width) * 100),
    originY: clampPercent(((card.top + card.height / 2 - container.top) / container.height) * 100),
  };
}

export function PetOffice({
  actors,
  primaryActorId,
  speech,
  onFocus,
  onMenu,
  onCollapse,
}: PetOfficeProps) {
  const [focused, setFocused] = useState<OfficeFocus | null>(null);
  const zones = groupOfficeZones(actors);
  const focusedZone =
    focused === null ? undefined : zones.find((zone) => zone.mode === focused.mode);

  if (focused === null || focusedZone === undefined) {
    return (
      <OfficeOverview
        onCollapse={onCollapse}
        onEnter={(mode, element) => {
          setFocused({ mode, ...originFromCard(element) });
        }}
        zones={zones}
      />
    );
  }

  const zoneSpeech =
    speech !== undefined && focusedZone.actors.some((actor) => actor.actorId === speech.actorId)
      ? speech
      : undefined;

  return (
    <OfficeRoom
      onBack={() => setFocused(null)}
      onCollapse={onCollapse}
      onFocus={onFocus}
      onMenu={onMenu}
      primaryActorId={primaryActorId}
      speech={zoneSpeech}
      zone={focusedZone}
      zoomOriginX={focused.originX}
      zoomOriginY={focused.originY}
    />
  );
}
