import type { ComputerGuideBridge, ComputerGuideElement, ComputerGuideState } from "@answra/shared";
import { useEffect, useRef, useState } from "react";
import "./ComputerGuideOverlay.css";

interface ComputerGuideOverlayAppProps {
  readonly bridge?: ComputerGuideBridge;
}
const EMPTY_ELEMENTS: readonly ComputerGuideElement[] = [];
const GUIDE_COLORS = {
  amber: { main: "#ffd166", glow: "rgba(255, 190, 70, 0.42)" },
  blue: { main: "#74c7ff", glow: "rgba(70, 170, 255, 0.42)" },
  red: { main: "#ff7d87", glow: "rgba(255, 75, 100, 0.42)" },
} as const;

export function ComputerGuideOverlayApp({ bridge }: ComputerGuideOverlayAppProps) {
  const platform =
    bridge ?? (globalThis as { answraComputerGuide?: ComputerGuideBridge }).answraComputerGuide;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [scene, setScene] = useState<ComputerGuideState | null>(null);
  useEffect(() => platform?.onSceneChanged(setScene), [platform]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = (): void => drawScene(canvas, scene?.elements ?? EMPTY_ELEMENTS);
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [scene]);
  return <canvas className="computer-guide-canvas" ref={canvasRef} />;
}

function drawScene(canvas: HTMLCanvasElement, elements: readonly ComputerGuideElement[]): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const scale = window.devicePixelRatio || 1;
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const element of elements) drawElement(context, element, width, height);
}

function drawElement(
  context: CanvasRenderingContext2D,
  element: ComputerGuideElement,
  width: number,
  height: number,
): void {
  const colors = GUIDE_COLORS[element.color ?? "amber"];
  context.save();
  context.strokeStyle = colors.main;
  context.fillStyle = colors.main;
  context.shadowColor = colors.glow;
  context.shadowBlur = 12;
  if (element.kind === "circle") {
    const center = point(element.x, element.y, width, height);
    const radius = (element.radius * Math.min(width, height)) / 1000;
    context.beginPath();
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
    context.lineWidth = 4;
    context.stroke();
  } else if (element.kind === "rect") {
    const x = (element.x * width) / 1000;
    const y = (element.y * height) / 1000;
    const rectWidth = (element.width * width) / 1000;
    const rectHeight = (element.height * height) / 1000;
    context.lineWidth = 4;
    roundedRect(context, x, y, rectWidth, rectHeight, Math.min(14, rectWidth / 5, rectHeight / 5));
    context.stroke();
  } else if (element.kind === "label") {
    drawLabel(context, element, colors, width, height);
  } else {
    const points = element.kind === "arrow" ? [element.from, element.to] : element.points;
    const projected = points.map((item) => point(item.x, item.y, width, height));
    const first = projected[0];
    const second = projected[1];
    if (first && second) {
      context.lineWidth = element.kind === "arrow" ? 4 : 5;
      drawSmoothPath(context, projected);
      context.stroke();
      if (element.kind === "arrow") drawArrowHead(context, first, second);
    }
  }
  context.restore();
}

function point(x: number, y: number, width: number, height: number): { x: number; y: number } {
  return { x: (x * width) / 1000, y: (y * height) / 1000 };
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const right = x + width;
  const bottom = y + height;
  context.beginPath();
  context.moveTo(x + radius, y);
  context.lineTo(right - radius, y);
  context.quadraticCurveTo(right, y, right, y + radius);
  context.lineTo(right, bottom - radius);
  context.quadraticCurveTo(right, bottom, right - radius, bottom);
  context.lineTo(x + radius, bottom);
  context.quadraticCurveTo(x, bottom, x, bottom - radius);
  context.lineTo(x, y + radius);
  context.quadraticCurveTo(x, y, x + radius, y);
  context.closePath();
}

function drawSmoothPath(
  context: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
): void {
  const first = points[0];
  if (!first) return;
  context.beginPath();
  context.moveTo(first.x, first.y);
  if (points.length === 2) {
    const last = points[1];
    if (last) context.lineTo(last.x, last.y);
    return;
  }
  for (let index = 1; index < points.length - 1; index += 1) {
    const current = points[index];
    const next = points[index + 1];
    if (!current || !next) continue;
    context.quadraticCurveTo(
      current.x,
      current.y,
      (current.x + next.x) / 2,
      (current.y + next.y) / 2,
    );
  }
  const penultimate = points[points.length - 2];
  const last = points[points.length - 1];
  if (penultimate && last) context.quadraticCurveTo(penultimate.x, penultimate.y, last.x, last.y);
}

function drawArrowHead(
  context: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
): void {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const headLength = 15;
  context.beginPath();
  context.moveTo(to.x, to.y);
  context.lineTo(
    to.x - headLength * Math.cos(angle - 0.48),
    to.y - headLength * Math.sin(angle - 0.48),
  );
  context.lineTo(
    to.x - headLength * Math.cos(angle + 0.48),
    to.y - headLength * Math.sin(angle + 0.48),
  );
  context.closePath();
  context.fill();
}

function drawLabel(
  context: CanvasRenderingContext2D,
  element: Extract<ComputerGuideElement, { kind: "label" }>,
  colors: (typeof GUIDE_COLORS)[keyof typeof GUIDE_COLORS],
  width: number,
  height: number,
): void {
  const anchor = point(element.x, element.y, width, height);
  const fontSize = Math.max(14, Math.min(20, width / 96));
  const paddingX = 11;
  const paddingY = 8;
  context.font = `600 ${fontSize}px Inter, "Segoe UI", sans-serif`;
  const boxWidth = context.measureText(element.text).width + paddingX * 2;
  const boxHeight = fontSize + paddingY * 2;
  const boxX = Math.min(Math.max(8, anchor.x + 14), width - boxWidth - 8);
  const boxY = Math.min(Math.max(8, anchor.y - boxHeight - 14), height - boxHeight - 8);
  context.fillStyle = "rgba(16, 24, 40, 0.88)";
  context.shadowColor = colors.glow;
  context.shadowBlur = 16;
  roundedRect(context, boxX, boxY, boxWidth, boxHeight, 10);
  context.fill();
  context.shadowBlur = 0;
  context.strokeStyle = colors.main;
  context.lineWidth = 1.5;
  context.stroke();
  context.fillStyle = "#ffffff";
  context.fillText(element.text, boxX + paddingX, boxY + paddingY + fontSize * 0.82);
}
