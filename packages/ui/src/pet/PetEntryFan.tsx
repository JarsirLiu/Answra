import type { CSSProperties, RefObject } from "react";
import { ICON } from "../tokens";
import { PET_ENTRIES, type PetEntryDefinition } from "./petEntries";

interface PetEntryFanProps {
  /** 单元测试/排版夹具可选的引用；运行时的命中检测在 main，不需要它。 */
  fanRef?: RefObject<HTMLDivElement | null>;
  onSelect: (entry: PetEntryDefinition) => void;
}

/** 功能入口组：只把点击交给上层发动作，不判断场景或占用。 */
export function PetEntryFan({ fanRef, onSelect }: PetEntryFanProps) {
  return (
    <div className="pet-entry-fan" ref={fanRef}>
      {PET_ENTRIES.map((entry) => {
        const Icon = entry.icon;
        return (
          <button
            className="pet-entry"
            data-pet-hit="true"
            key={entry.id}
            onClick={() => onSelect(entry)}
            style={
              {
                "--entry-lift": `${entry.lift}px`,
                "--entry-order": entry.order,
              } as CSSProperties
            }
            type="button"
          >
            <span aria-hidden="true" className="pet-entry-icon">
              <Icon size={ICON} />
            </span>
            <span className="pet-entry-label">{entry.label}</span>
          </button>
        );
      })}
    </div>
  );
}
