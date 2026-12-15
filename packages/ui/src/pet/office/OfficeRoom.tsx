/**
 * 单个办公区特写：该办公区的 2.5D 房间背景 + 工位（猫在桌后 + 名牌 + 状态灯）。
 * 只消费已分区的场景与气泡文本；点击工位发 focus，返回由上层切回概览。
 */
import type { PetSpeech } from "@answra/shared";
import { ArrowLeft, MessagesSquare } from "lucide-react";
import { ICON_SM } from "../../tokens";
import { PetBubble } from "../PetBubble";
import { PetStage } from "../PetStage";
import { PET_STATE_LABELS } from "../petView";
import { OFFICE_DESK_URL, OFFICE_ROOM_URL } from "./officeAssets";
import type { OfficeZoneView } from "./officeZones";
import "./officeShared.css";
import "./OfficeRoom.css";

/** 一屏最多摆几张工位；超出的 actor 只在标题旁报数，不挤掉正在工作的工位。 */
const VISIBLE_STATIONS = 3;

/** 空工位的稳定键：工位数量固定，避免用数组下标当 key。 */
const EMPTY_SEAT_KEYS = ["seat-left", "seat-mid", "seat-right"] as const;

interface OfficeRoomProps {
  zone: OfficeZoneView;
  primaryActorId: string;
  speech: PetSpeech | undefined;
  zoomOriginX: number;
  zoomOriginY: number;
  onBack: () => void;
  onFocus: (actorId: string) => void;
  onMenu: (actorId: string) => void;
  onCollapse: () => void;
}

export function OfficeRoom({
  zone,
  primaryActorId,
  speech,
  zoomOriginX,
  zoomOriginY,
  onBack,
  onFocus,
  onMenu,
  onCollapse,
}: OfficeRoomProps) {
  const visible = zone.actors.slice(0, VISIBLE_STATIONS);
  const hidden = zone.actors.length - visible.length;
  const emptySeats = Math.max(0, VISIBLE_STATIONS - visible.length);

  return (
    <main
      className="pet-office office-room-scene"
      data-pet-hit="true"
      style={{ transformOrigin: `${zoomOriginX}% ${zoomOriginY}%` }}
    >
      <img
        alt=""
        aria-hidden="true"
        className="office-room-bg"
        draggable={false}
        src={OFFICE_ROOM_URL[zone.mode]}
      />

      <header className="office-topbar">
        <span className="office-room-heading">
          <button className="office-back" onClick={onBack} type="button">
            <ArrowLeft aria-hidden="true" size={ICON_SM} />
            办公区概览
          </button>
          <span className="office-title">
            {zone.label}
            {hidden > 0 ? <span className="office-more">+{hidden}</span> : null}
          </span>
        </span>
        <button className="office-collapse" onClick={onCollapse} type="button">
          收起
        </button>
      </header>

      {speech === undefined ? null : (
        <div className="office-bubble">
          <PetBubble text={speech.text} tone={speech.tone} />
        </div>
      )}

      <div className="office-stations">
        {visible.map((actor) => (
          <button
            className="office-station"
            data-primary={actor.actorId === primaryActorId}
            data-state={actor.state}
            key={actor.actorId}
            onClick={() => onFocus(actor.actorId)}
            onContextMenu={(event) => {
              event.preventDefault();
              onMenu(actor.actorId);
            }}
            type="button"
          >
            {actor.conversationCount > 1 ? (
              <span className="office-count" title={`${actor.conversationCount} 个会话`}>
                <MessagesSquare aria-hidden="true" size={ICON_SM} />
                {actor.conversationCount}
              </span>
            ) : null}
            <span className="office-actor">
              <PetStage state={actor.state} />
            </span>
            <img
              alt=""
              aria-hidden="true"
              className="office-desk"
              draggable={false}
              src={OFFICE_DESK_URL}
            />
            <span className="office-plate">
              <span className="office-state-dot" />
              <span className="office-label">{actor.label}</span>
              <span className="office-state">{PET_STATE_LABELS[actor.state]}</span>
            </span>
          </button>
        ))}
        {EMPTY_SEAT_KEYS.slice(0, emptySeats).map((key) => (
          <div aria-hidden="true" className="office-station office-station--empty" key={key}>
            <img alt="" className="office-desk" draggable={false} src={OFFICE_DESK_URL} />
            <span className="office-plate">
              <span className="office-state-dot" />
              <span className="office-label">空闲工位</span>
            </span>
          </div>
        ))}
      </div>
    </main>
  );
}
