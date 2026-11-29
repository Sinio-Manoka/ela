import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { platform as getOsPlatform } from "@tauri-apps/plugin-os";

const ZOOM_STORAGE_KEY = "ela:zoom-factor:v1";
const MIN_ZOOM = 0.7;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.1;

export type DesktopPlatform = "macos" | "windows" | "linux";

export function detectPlatform(): DesktopPlatform {
  if (isTauri()) {
    const os = getOsPlatform();
    if (os === "macos") return "macos";
    if (os === "windows") return "windows";
    return "linux";
  }

  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("mac")) return "macos";
  if (ua.includes("win")) return "windows";
  return "linux";
}

export function formatShortcut(key: string, os: DesktopPlatform): string {
  const mod = os === "macos" ? "⌘" : "Ctrl+";
  return `${mod}${key}`;
}

export function revealWindow(): void {
  if (!isTauri()) return;
  requestAnimationFrame(() => {
    void getCurrentWindow().show();
  });
}

export interface DesktopWindowState {
  platform: DesktopPlatform;
  isNative: boolean;
  isMaximized: boolean;
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
}

export function useDesktopWindow(): DesktopWindowState {
  const [os] = useState<DesktopPlatform>(() => detectPlatform());
  const [isMaximized, setIsMaximized] = useState(false);
  const isNative = isTauri();

  useEffect(() => {
    if (!isNative) return;
    const appWindow = getCurrentWindow();
    let active = true;

    const syncMaximized = async () => {
      try {
        const maximized = await appWindow.isMaximized();
        if (active) setIsMaximized(maximized);
      } catch {
        // Window may be closing.
      }
    };

    void syncMaximized();

    let unlisten: (() => void) | undefined;
    void appWindow
      .onResized(() => {
        void syncMaximized();
      })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [isNative]);

  const minimize = useCallback(() => {
    if (!isNative) return;
    void getCurrentWindow().minimize();
  }, [isNative]);

  const toggleMaximize = useCallback(() => {
    if (!isNative) return;
    void getCurrentWindow().toggleMaximize();
  }, [isNative]);

  const close = useCallback(() => {
    if (!isNative) return;
    void getCurrentWindow().close();
  }, [isNative]);

  return {
    platform: os,
    isNative,
    isMaximized,
    minimize,
    toggleMaximize,
    close,
  };
}

function clampZoom(value: number): number {
  return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)) * 100) / 100;
}

function loadZoomFactor(): number {
  try {
    const raw = localStorage.getItem(ZOOM_STORAGE_KEY);
    if (!raw) return 1;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampZoom(parsed) : 1;
  } catch {
    return 1;
  }
}

function applyZoomFactor(factor: number): void {
  if (isTauri()) {
    void getCurrentWebview().setZoom(factor);
  } else {
    document.documentElement.style.zoom = String(factor);
  }
}

export function useWebviewZoom(os: DesktopPlatform) {
  const [zoom, setZoomState] = useState<number>(loadZoomFactor);
  const [hudVisible, setHudVisible] = useState(false);
  const timerRef = useRef<number | null>(null);

  const showHud = useCallback(() => {
    setHudVisible(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setHudVisible(false);
      timerRef.current = null;
    }, 1200);
  }, []);

  useEffect(() => {
    applyZoomFactor(zoom);
    try {
      localStorage.setItem(ZOOM_STORAGE_KEY, String(zoom));
    } catch {
      // Ignore storage errors.
    }
  }, [zoom]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const zoomIn = useCallback(() => {
    setZoomState((prev) => clampZoom(prev + ZOOM_STEP));
    showHud();
  }, [showHud]);

  const zoomOut = useCallback(() => {
    setZoomState((prev) => clampZoom(prev - ZOOM_STEP));
    showHud();
  }, [showHud]);

  const resetZoom = useCallback(() => {
    setZoomState(1);
    showHud();
  }, [showHud]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = os === "macos" ? event.metaKey : event.ctrlKey;
      if (!mod || event.altKey) return;

      if (
        event.key === "+" ||
        event.key === "=" ||
        event.code === "Equal" ||
        event.code === "NumpadAdd"
      ) {
        event.preventDefault();
        zoomIn();
      } else if (
        event.key === "-" ||
        event.key === "_" ||
        event.code === "Minus" ||
        event.code === "NumpadSubtract"
      ) {
        event.preventDefault();
        zoomOut();
      } else if (event.key === "0" || event.code === "Numpad0") {
        event.preventDefault();
        resetZoom();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [os, zoomIn, zoomOut, resetZoom]);

  return { zoom, hudVisible, zoomIn, zoomOut, resetZoom };
}
