import {
  BrowserWindowApp,
  ComputerGuideOverlayApp,
  FloatingBarApp,
  PetOverlayApp,
  PetWindowApp,
  ReplyBarWindowApp,
  SurfaceWindowApp,
} from "@answra/ui";
import { createRoot } from "react-dom/client";
import "@answra/ui/styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("缺少 #root 挂载点");

const surfaceKind = new URLSearchParams(window.location.search).get("surface");
// 浮窗外壳统一用 fit-content 让窗口按内容缩放；浏览器是填满窗口的普通页面，
// 单独标记 surface 让全局 CSS 只在这里把 html/body 还原成 100%。
document.documentElement.dataset.surface = surfaceKind ?? "main";
createRoot(container).render(
  surfaceKind === "reply" ? (
    <ReplyBarWindowApp />
  ) : surfaceKind === "browser" ? (
    <BrowserWindowApp />
  ) : surfaceKind === "surface" ? (
    <SurfaceWindowApp />
  ) : surfaceKind === "pet" ? (
    <PetWindowApp />
  ) : surfaceKind === "pet-overlay" ? (
    <PetOverlayApp />
  ) : surfaceKind === "computer-guide" ? (
    <ComputerGuideOverlayApp />
  ) : (
    <FloatingBarApp />
  ),
);
