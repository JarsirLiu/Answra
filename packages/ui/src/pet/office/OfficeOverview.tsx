/**
 * 办公区概览：三个办公区以 2.5D 房间卡片铺开，卡内列出每个 bot 的简单状态。
 * 只消费分组后的场景与回调，不认识会话内容；点卡片进入对应房间。
 */
import type { PetMode } from "@answra/shared";
import { ChevronRight } from "lucide-react";
import { ICON_SM } from "../../tokens";
import { PET_STATE_LABELS } from "../petView";
import { OFFICE_ROOM_URL } from "./officeAssets";
import type { OfficeZoneView } from "./officeZones";
import "./officeShared.css";
import "./OfficeOverview.css";

interface OfficeOverviewProps {
  zones: readonly OfficeZoneView[];
  onEnter: (mode: PetMode, element: HTMLElement) => void;
  onCollapse: () => void;
}

export function OfficeOverview({ zones, onEnter, onCollapse }: OfficeOverviewProps) {
  return (
    <main className="pet-office office-overview" data-pet-hit="true">
      <header className="office-topbar">
        <span className="office-title">办公区概览</span>
        <button className="office-collapse" onClick={onCollapse} type="button">
          收起
        </button>
      </header>

      <div className="office-zones">
        {zones.map((zone) => (
          <button
            className="office-zone"
            data-empty={zone.actors.length === 0}
            data-mode={zone.mode}
            key={zone.mode}
            onClick={(event) => onEnter(zone.mode, event.currentTarget)}
            type="button"
          >
            <img
              alt=""
              aria-hidden="true"
              className="office-zone-room"
              draggable={false}
              src={OFFICE_ROOM_URL[zone.mode]}
            />
            <span className="office-zone-head">
              <span className="office-zone-name">{zone.label}</span>
              <span className="office-zone-enter">
                进入
                <ChevronRight aria-hidden="true" size={ICON_SM} />
              </span>
            </span>
            <span className="office-zone-bots">
              {zone.actors.length === 0 ? (
                <span className="office-zone-empty">暂无助手</span>
              ) : (
                zone.actors.map((actor) => (
                  <span className="office-zone-bot" data-state={actor.state} key={actor.actorId}>
                    <span className="office-state-dot" />
                    <span className="office-bot-label">{actor.label}</span>
                    <span className="office-bot-state">{PET_STATE_LABELS[actor.state]}</span>
                  </span>
                ))
              )}
            </span>
          </button>
        ))}
      </div>
    </main>
  );
}
