import type { ButtonHTMLAttributes } from "react";

import "./SurfaceButton.css";

export type SurfaceButtonVariant = "default" | "primary" | "quiet" | "outline" | "danger";
export type SurfaceButtonSize = "xs" | "sm" | "md" | "lg";

export interface SurfaceButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: SurfaceButtonVariant;
  size?: SurfaceButtonSize;
  /** 圆形档：胶囊语言表面（如输入区动作钮）用正圆命中区，只改形状，不改尺寸与配色。 */
  round?: boolean;
}

/** 悬浮表面内的统一按钮基元；业务组件只选择语义变体和尺寸档，不自行拼按钮基础样式。 */
export function SurfaceButton({
  className,
  round = false,
  type = "button",
  variant = "default",
  size = "md",
  ...props
}: SurfaceButtonProps) {
  return (
    <button
      {...props}
      className={`surface-control surface-control--${variant} surface-control--${size}${round ? " surface-control--round" : ""}${className ? ` ${className}` : ""}`}
      type={type}
    />
  );
}
