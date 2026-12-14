import { PET_STATES } from "@answra/shared";
import { PetStage } from "./PetStage";
import { PET_STATE_LABELS } from "./petView";
import "./PetStateGallery.css";

/**
 * 状态预览：把同一套 `PetStage` 铺成网格，供设置页审阅形象。
 * 它只渲染静态枚举，不参与真实状态派生，也不向主进程发布状态。
 */
export function PetStateGallery() {
  return (
    <ul aria-label="桌面形象状态预览" className="pet-gallery">
      {PET_STATES.map((state) => (
        <li className="pet-window-root pet-gallery-item" data-state={state} key={state}>
          <PetStage state={state} />
          <span className="pet-gallery-label">{PET_STATE_LABELS[state]}</span>
        </li>
      ))}
    </ul>
  );
}
