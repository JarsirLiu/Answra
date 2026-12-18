import type { BrowserWindow } from "electron";
import { setWindowCaptureProtection } from "./windowCaptureProtection";
import { isNonActivatingPlatform } from "./windowInteractionPolicy";

export type WindowRole =
  | "main"
  | "reply-bar"
  | "surface"
  | "pet"
  | "pet-overlay"
  | "selection-overlay"
  | "computer-overlay"
  | "browser";
export type CaptureProtectionPolicy = "stealth-only" | "always" | "never";
export type WindowFocusEvent = {
  window: BrowserWindow;
  focused: boolean;
  visible: boolean;
};

export interface WindowSurfaceDescriptor {
  role: WindowRole;
  captureProtection: CaptureProtectionPolicy;
  failClosed?: boolean;
}

export interface WindowSurfaceRegistryOptions {
  applyCaptureProtection: (window: BrowserWindow, enabled: boolean) => boolean;
  onPolicyFailure?: (window: BrowserWindow, role: WindowRole) => void;
  platform?: NodeJS.Platform;
}

interface SurfacePolicy {
  alwaysOnTopLevel: "floating" | "pop-up-menu" | "screen-saver";
  /** 普通浏览器窗口需要参与正常的 z-order；缺省沿用浮层的 topmost 行为。 */
  alwaysOnTop?: boolean;
  /**
   * 可见期间参与置顶守护（Windows）。选择浮层自己安排 z-order，
   * 运行时的重新抬高会打断它的 show/moveTop 序列。
   */
  topmostKeeper?: boolean;
  /** `stealth` surfaces are non-activating while stealth is on, or unknown at startup. */
  nonActivating: "always" | "stealth" | "never";
}

interface ManagedWindow {
  descriptor: WindowSurfaceDescriptor;
  onShow: () => void;
  onResize: () => void;
  onRestore: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onHide: () => void;
  onClosed: () => void;
}

const SURFACE_POLICIES: Record<WindowRole, SurfacePolicy> = {
  main: { alwaysOnTopLevel: "floating", topmostKeeper: true, nonActivating: "stealth" },
  "reply-bar": { alwaysOnTopLevel: "floating", topmostKeeper: true, nonActivating: "stealth" },
  surface: { alwaysOnTopLevel: "floating", topmostKeeper: true, nonActivating: "stealth" },
  pet: { alwaysOnTopLevel: "floating", topmostKeeper: true, nonActivating: "always" },
  /** 入口/气泡浮层：比宠物窗口高一档，但不参与置顶守护，避免两窗互相抢 z-order。 */
  "pet-overlay": { alwaysOnTopLevel: "pop-up-menu", topmostKeeper: false, nonActivating: "always" },
  "selection-overlay": { alwaysOnTopLevel: "screen-saver", nonActivating: "always" },
  "computer-overlay": {
    alwaysOnTopLevel: "pop-up-menu",
    topmostKeeper: false,
    nonActivating: "always",
  },
  browser: { alwaysOnTopLevel: "floating", alwaysOnTop: false, nonActivating: "never" },
};

/**
 * 置顶是持续约束，不是一次性动作：Windows 没有“永久置顶”标志，最大化/全屏应用
 * （如安防监控客户端）会把自己抬到最前并盖住悬浮条。可见期间按这个间隔重新抬高，
 * 让用户在别的应用里工作时悬浮条仍然可点。
 */
const TOPMOST_KEEPER_INTERVAL_MS = 1_000;

const DEFAULT_OPTIONS: WindowSurfaceRegistryOptions = {
  applyCaptureProtection: setWindowCaptureProtection,
};

/** Registers native surfaces and coordinates policies shared across their lifecycles. */
export function createWindowSurfaceRegistry(
  options: WindowSurfaceRegistryOptions = DEFAULT_OPTIONS,
) {
  const platform = options.platform ?? process.platform;
  const managed = new Map<BrowserWindow, ManagedWindow>();
  const ownerByChild = new Map<BrowserWindow, BrowserWindow>();
  const childByOwner = new Map<BrowserWindow, BrowserWindow>();
  const focusSubscribers = new Set<(event: WindowFocusEvent) => void>();
  let stealthEnabled = false;
  // The renderer reports the persisted stealth setting asynchronously. Until it
  // arrives, stealth-capable surfaces stay non-activating (the pre-existing
  // fail-closed behavior) instead of briefly becoming focusable during startup.
  let stealthConfigured = false;
  let focusedWindow: BrowserWindow | undefined;
  let topmostKeeperTimer: ReturnType<typeof setInterval> | undefined;

  function register(window: BrowserWindow, descriptor: WindowSurfaceDescriptor): () => void {
    if (window.isDestroyed()) throw new Error("Cannot register a destroyed BrowserWindow");
    if (managed.has(window)) throw new Error(`BrowserWindow ${window.id} is already registered`);

    const entry: ManagedWindow = {
      descriptor,
      // The Windows selection overlay applies capture protection after its
      // non-activating show + moveTop sequence. Reapplying HWND styles from the
      // synchronous show event would insert another native window operation
      // between those steps.
      onShow: () => {
        if (descriptor.role !== "selection-overlay") {
          apply(window, "show", true);
          nudgeTopmost(window, descriptor.role);
        }
      },
      onResize: () => {
        apply(window, "resize");
        nudgeTopmost(window, descriptor.role);
      },
      onRestore: () => apply(window, "restore", true),
      onFocus: () => {
        focusedWindow = window;
        publishFocus(window, true);
        const child = childByOwner.get(window);
        if (child) reconcileAbove(child, window);
      },
      onBlur: () => {
        if (focusedWindow === window) focusedWindow = undefined;
        reassertNonActivating(window, descriptor.role);
        publishFocus(window, false);
      },
      // Mirror Natively's Windows guard: native lifecycle changes can restore focusability.
      onHide: () => reassertNonActivating(window, descriptor.role),
      onClosed: () => unregister(window),
    };
    managed.set(window, entry);
    window.on("show", entry.onShow);
    window.on("resize", entry.onResize);
    window.on("restore", entry.onRestore);
    window.on("focus", entry.onFocus);
    window.on("blur", entry.onBlur);
    window.on("hide", entry.onHide);
    window.once("closed", entry.onClosed);
    apply(window, "register", true);
    startTopmostKeeper();

    return () => unregister(window);
  }

  function prepareToShow(window: BrowserWindow): boolean {
    const entry = managed.get(window);
    if (!entry || window.isDestroyed()) return false;
    return apply(window, "before-show", true);
  }

  function prepareCaptureProtection(window: BrowserWindow): boolean {
    const entry = managed.get(window);
    if (!entry || window.isDestroyed()) return false;
    return applyCapturePolicy(window, entry.descriptor, "capture-protection");
  }

  function attachAbove(child: BrowserWindow, owner: BrowserWindow): void {
    const childEntry = managed.get(child);
    const ownerEntry = managed.get(owner);
    if (!childEntry || !ownerEntry) throw new Error("Both windows must be registered");
    if (child.isDestroyed() || owner.isDestroyed()) return;

    const previousOwner = ownerByChild.get(child);
    if (previousOwner === owner) {
      reconcileAbove(child, owner);
      return;
    }
    if (previousOwner) {
      ownerByChild.delete(child);
      if (childByOwner.get(previousOwner) === child) childByOwner.delete(previousOwner);
      if (!child.isDestroyed()) child.setParentWindow(null);
    }

    const existingChild = childByOwner.get(owner);
    if (existingChild && existingChild !== child) detachOwner(existingChild);
    ownerByChild.set(child, owner);
    childByOwner.set(owner, child);
    child.setParentWindow(owner);
    reconcileAbove(child, owner);
  }

  function subscribeFocus(listener: (event: WindowFocusEvent) => void): () => void {
    focusSubscribers.add(listener);
    return () => focusSubscribers.delete(listener);
  }

  function setStealthEnabled(enabled: boolean): boolean {
    stealthEnabled = enabled;
    stealthConfigured = true;
    return applyAll("stealth-change", true);
  }

  function refresh(reason = "refresh"): boolean {
    return applyAll(reason);
  }

  function unregister(window: BrowserWindow): void {
    const entry = managed.get(window);
    if (!entry) return;
    detachOwner(window);
    const child = childByOwner.get(window);
    if (child) detachOwner(child);
    managed.delete(window);
    if (managed.size === 0) stopTopmostKeeper();
    window.removeListener("show", entry.onShow);
    window.removeListener("resize", entry.onResize);
    window.removeListener("restore", entry.onRestore);
    window.removeListener("focus", entry.onFocus);
    window.removeListener("blur", entry.onBlur);
    window.removeListener("hide", entry.onHide);
    window.removeListener("closed", entry.onClosed);
    if (focusedWindow === window) focusedWindow = undefined;
  }

  function detachOwner(child: BrowserWindow): void {
    const owner = ownerByChild.get(child);
    if (!owner) return;
    ownerByChild.delete(child);
    if (childByOwner.get(owner) === child) childByOwner.delete(owner);
    if (!child.isDestroyed()) child.setParentWindow(null);
  }

  function applyAll(reason: string, reconcileSurface = false): boolean {
    let succeeded = true;
    for (const window of managed.keys())
      succeeded = apply(window, reason, reconcileSurface) && succeeded;
    return succeeded;
  }

  function apply(window: BrowserWindow, reason: string, reconcileSurface = false): boolean {
    const entry = managed.get(window);
    if (!entry || window.isDestroyed()) return false;
    if (reconcileSurface) applySurfacePolicy(window, entry.descriptor.role);
    return applyCapturePolicy(window, entry.descriptor, reason);
  }

  function applySurfacePolicy(window: BrowserWindow, role: WindowRole): void {
    if (window.isDestroyed()) return;
    const policy = SURFACE_POLICIES[role];
    if (policy.alwaysOnTop !== false) window.setAlwaysOnTop(true, topmostLevel(policy));
    if (!isNonActivatingPlatform(platform)) return;
    const nonActivating = isNonActivatingPolicy(policy);
    // Main, reply, and declarative surfaces are unfocusable for the entire
    // stealth lifetime; this is the native backstop for the renderer guard.
    if (role === "main" || role === "reply-bar" || role === "surface") {
      window.setFocusable(!nonActivating);
    } else if (nonActivating) {
      window.setFocusable(false);
    }
  }

  /**
   * Windows 上 Electron 在每次激活后会把 `floating` 层级移到任务栏之下
   * （`native_window_views.cc` 的 `MoveBehindTaskBarIfNeeded`）；最大化/全屏应用
   * 可能处在这条线之上，把悬浮条盖住。`screen-saver` 是唯一会留在任务栏之上的档位，
   * 截图选区浮层也已使用同一档位。macOS 保持 `floating`：panel 已能跨 Space 与
   * 原生全屏，抬到 screen-saver 会连菜单栏一起盖住。
   */
  function topmostLevel(policy: SurfacePolicy): "floating" | "pop-up-menu" | "screen-saver" {
    return platform === "win32" && policy.alwaysOnTopLevel === "floating"
      ? "screen-saver"
      : policy.alwaysOnTopLevel;
  }

  /**
   * 把可见的置顶窗口重新抬回最前。Windows 没有“永久置顶”标志，另一个
   * always-on-top 窗口被激活后就会排在前面，所以这是一条持续约束：
   * 保留 topmost 样式（丢失时补回），并按秒级重新抬 z-order。
   * `moveTop` 不激活窗口，不抢用户正在输入的焦点。
   */
  function nudgeTopmost(window: BrowserWindow, role: WindowRole): void {
    const policy = SURFACE_POLICIES[role];
    if (policy.topmostKeeper !== true || policy.alwaysOnTop === false) return;
    if (window.isDestroyed() || !window.isVisible()) return;
    if (!window.isAlwaysOnTop()) window.setAlwaysOnTop(true, topmostLevel(policy));
    window.moveTop();
  }

  /** 只在 Windows 上按秒抬高；macOS 的 panel 层级已在系统侧生效，不需要轮询。 */
  function startTopmostKeeper(): void {
    if (topmostKeeperTimer || platform !== "win32") return;
    topmostKeeperTimer = setInterval(() => {
      for (const [window, entry] of managed) nudgeTopmost(window, entry.descriptor.role);
    }, TOPMOST_KEEPER_INTERVAL_MS);
    // 不因一个维护性定时器拖住进程退出。
    topmostKeeperTimer.unref?.();
  }

  function stopTopmostKeeper(): void {
    if (!topmostKeeperTimer) return;
    clearInterval(topmostKeeperTimer);
    topmostKeeperTimer = undefined;
  }

  function reassertNonActivating(window: BrowserWindow, role: WindowRole): void {
    const policy = SURFACE_POLICIES[role];
    if (
      isNonActivatingPolicy(policy) &&
      isNonActivatingPlatform(platform) &&
      window.isFocusable()
    ) {
      window.setFocusable(false);
    }
  }

  function isNonActivatingPolicy(policy: SurfacePolicy): boolean {
    return (
      policy.nonActivating === "always" ||
      (policy.nonActivating === "stealth" && (stealthEnabled || !stealthConfigured))
    );
  }

  function applyCapturePolicy(
    window: BrowserWindow,
    descriptor: WindowSurfaceDescriptor,
    reason: string,
  ): boolean {
    const shouldProtect =
      descriptor.captureProtection === "always" ||
      (descriptor.captureProtection === "stealth-only" && stealthEnabled);
    const succeeded =
      descriptor.captureProtection === "never" ||
      options.applyCaptureProtection(window, shouldProtect);

    if (!succeeded) {
      console.warn("[window][policy] capture protection failed", {
        role: descriptor.role,
        windowId: window.id,
        reason,
        stealthEnabled,
        failClosed: descriptor.failClosed ?? false,
      });
      if (descriptor.failClosed) {
        window.hide();
        options.onPolicyFailure?.(window, descriptor.role);
      }
    }
    return succeeded;
  }

  function reconcileAbove(child: BrowserWindow, owner: BrowserWindow): void {
    if (child.isDestroyed() || owner.isDestroyed() || ownerByChild.get(child) !== owner) return;
    child.setParentWindow(owner);
    applySurfacePolicy(child, "selection-overlay");
    // Windows 上 floating/pop-up-menu 两个 alwaysOnTop 层级都映射到同一
    // HWND_TOPMOST 带，setAlwaysOnTop 不会保证 owned 窗口排在 owner 之上；
    // 必须显式 moveAbove，否则候选窗口会被 owner 内的 DOM（发送按钮等）盖住。
    child.moveAbove(owner.getMediaSourceId());
  }

  function publishFocus(window: BrowserWindow, focused: boolean): void {
    const event = { window, focused, visible: !window.isDestroyed() && window.isVisible() };
    for (const listener of focusSubscribers) listener(event);
  }

  return {
    attachAbove,
    get focusedWindow() {
      return focusedWindow && !focusedWindow.isDestroyed() ? focusedWindow : undefined;
    },
    get size() {
      return managed.size;
    },
    prepareCaptureProtection,
    prepareToShow,
    refresh,
    register,
    setStealthEnabled,
    subscribeFocus,
    unregister,
  };
}
