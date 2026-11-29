import { FolderOpen, Globe, Settings, X } from "lucide-react";
import type { Panel } from "../../model";
import { ICON, ICON_STROKE } from "../../tokens";
import { IconButton } from "../controls/IconButton";
import { SurfaceButton } from "../controls/SurfaceButton";
import { ChevronDownGlyph } from "../icons";
import "./WorkspaceControls.css";

interface WorkspaceControlsProps {
  panel: Panel;
  onTogglePanel: (panel: Exclude<Panel, "closed">) => void;
  onClose: () => void;
  /** 桌面提供浏览器浮窗入口时传入；测试与浏览器预览可以没有，此时不渲染按钮。 */
  onOpenBrowser?: (() => void) | undefined;
}

/**
 * 第三段：跨模式通用的工作区入口与应用控制。
 * 笔记本入口只保留一个：笔记与资料共用同一块工作区面板，
 * 不再为同一个目标提供两个并列入口。
 * 公告不在此处单独设入口：它收进设置面板的「公告」Tab，避免顶栏三段膨胀。
 * 浏览器是独立窗口而不是面板，只有桌面提供入口时才占位。
 */
export function WorkspaceControls({
  panel,
  onTogglePanel,
  onClose,
  onOpenBrowser,
}: WorkspaceControlsProps) {
  return (
    <>
      {__ANSWRA_FEATURE_WORKSPACE__ && (
        <SurfaceButton
          aria-label="打开笔记本"
          className={`utility-action utility-action--destination${panel === "notes" ? " is-active" : ""}`}
          onClick={() => onTogglePanel("notes")}
          type="button"
        >
          <FolderOpen aria-hidden="true" size={ICON} strokeWidth={ICON_STROKE} />
          <span className="destination-label">
            <small>记录到</small>
            <strong>笔记本</strong>
          </span>
          <ChevronDownGlyph className="destination-chevron" />
        </SurfaceButton>
      )}
      {onOpenBrowser && (
        <IconButton
          className="utility-action"
          icon={Globe}
          label="打开浏览器"
          onClick={onOpenBrowser}
        />
      )}
      <IconButton
        className={`utility-action${panel === "settings" ? " is-active" : ""}`}
        icon={Settings}
        label="打开设置"
        onClick={() => onTogglePanel("settings")}
      />
      <IconButton
        className="utility-action utility-action--close"
        icon={X}
        label="关闭应用"
        onClick={onClose}
      />
    </>
  );
}
