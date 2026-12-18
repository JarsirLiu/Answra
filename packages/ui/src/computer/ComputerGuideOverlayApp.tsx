import type { ComputerGuideBridge, ComputerGuideElement, ComputerGuideState } from "@answra/shared";
import { useEffect, useRef, useState } from "react";
import "./ComputerGuideOverlay.css";

interface ComputerGuideOverlayAppProps {
  readonly bridge?: ComputerGuideBridge;
}

const EMPTY_ELEMENTS: readonly ComputerGuideElement[] = [];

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

const GUIDE_COLORS = {
  amber: "#ffc56b",
  blue: "#77bfff",
  red: "#ff7d87",
} as const;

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

  for (const element of elements) {
    context.strokeStyle = GUIDE_COLORS[element.color ?? "amber"];
    context.fillStyle = GUIDE_COLORS[element.color ?? "amber"];
    context.lineWidth = 3;
    drawElement(context, element, width, height);
  }
}

function drawElement(
  context: CanvasRenderingContext2D,
  element: ComputerGuideElement,
  width: number,
  height: number,
): void {
  if (element.kind === "circle") {
    context.beginPath();
    context.ellipse(
      (element.x * width) / 1000,
      (element.y * height) / 1000,
      (element.radius * width) / 1000,
      (element.radius * height) / 1000,
      0,
      0,
      Math.PI * 2,
    );
    context.stroke();
    return;
  }

  if (element.kind === "rect") {
    context.strokeRect(
      (element.x * width) / 1000,
      (element.y * height) / 1000,
      (element.width * width) / 1000,
      (element.height * height) / 1000,
    );
    return;
  }

  if (element.kind === "label") {
    context.font = "600 16px sans-serif";
    context.fillText(element.text, (element.x * width) / 1000, (element.y * height) / 1000);
    return;
  }

  const points = element.kind === "arrow" ? [element.from, element.to] : element.points;
  const firstPoint = points[0];
  if (!firstPoint) return;
  context.beginPath();
  context.moveTo((firstPoint.x * width) / 1000, (firstPoint.y * height) / 1000);
  for (const point of points.slice(1)) {
    context.lineTo((point.x * width) / 1000, (point.y * height) / 1000);
  }
  context.stroke();

  if (element.kind === "arrow") {
    drawArrowHead(context, element.from, element.to, width, height);
  }
}

function drawArrowHead(
  context: CanvasRenderingContext2D,
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  width: number,
  height: number,
): void {
  const fromX = (from.x * width) / 1000;
  const fromY = (from.y * height) / 1000;
  const toX = (to.x * width) / 1000;
  const toY = (to.y * height) / 1000;
  const angle = Math.atan2(toY - fromY, toX - fromX);
  const headLength = 12;
  context.beginPath();
  context.moveTo(toX, toY);
  context.lineTo(
    toX - headLength * Math.cos(angle - 0.5),
    toY - headLength * Math.sin(angle - 0.5),
  );
  context.lineTo(
    toX - headLength * Math.cos(angle + 0.5),
    toY - headLength * Math.sin(angle + 0.5),
  );
  context.closePath();
  context.fill();
}
