/** 语音开关按钮：图标表达当前状态，可访问名表达点击后的动作，`aria-pressed` 等于真实采集状态。 */
import { Mic, MicOff } from "lucide-react";
import { IconButton } from "../../components/controls/IconButton";
import type { SurfaceButtonSize } from "../../components/controls/SurfaceButton";

interface MicrophoneButtonProps {
  /** 真实采集状态；图标、`aria-pressed` 与可访问名都由它派生，调用方不得自行拼装。 */
  active: boolean;
  disabled?: boolean;
  /** 未监听时点击的动作说明。 */
  offLabel: string;
  /** 监听中时点击的动作说明。 */
  onLabel: string;
  onClick: () => void;
  /** 默认 `sm` 供 header 使用；底部语音条等大命中区显式传 `md`。 */
  size?: SurfaceButtonSize;
}

export function MicrophoneButton({
  active,
  disabled,
  offLabel,
  onLabel,
  onClick,
  size = "sm",
}: MicrophoneButtonProps) {
  return (
    <IconButton
      aria-pressed={active}
      disabled={disabled}
      icon={active ? Mic : MicOff}
      label={active ? onLabel : offLabel}
      onClick={onClick}
      size={size}
      variant="quiet"
    />
  );
}
