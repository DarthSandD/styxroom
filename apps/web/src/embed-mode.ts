/**
 * This page is embedded in someone else's (a guest in the room) StyxRoom desktop main window: the
 * desktop's left sidebar is its own room list, and the other person's room (this page) sits on the
 * right. When the desktop opens it, the URL carries `?styxroom-embed=<titlebar mode>`
 * (see apps/desktop/src/remote-embed.ts), and on seeing it this page:
 * - does not draw its own left room list (data-embedded on html, see styles/embedded.css);
 * - makes room in the top bar for the desktop's titlebar and lets it drag the window
 *   (data-titlebar, the same desktop-titlebar.css as the desktop's local page); how much room to
 *   make comes from the desktop (the red/yellow/green buttons only get room when the sidebar is
 *   collapsed and this page reaches the far left of the window);
 * - has its top bar "Collapse sidebar" toggle the desktop's sidebar (the console tells the
 *   desktop, see announceSidebarToggle), and its pressed look follows it;
 * - follows the desktop's dark/light theme (without changing this page's stored theme setting).
 * Navigating inside the page (which drops the query parameter) still counts as embedded: it is
 * recorded in sessionStorage, for this one page only.
 * This page has no preload; the desktop only sends a few numbers, via window.__styxroomHost and
 * the `styxroom:host` event.
 */
import { useEffect, useState } from "react";
import "./styles/embedded.css";

export const EMBED_PARAM = "styxroom-embed";
const STORAGE_KEY = "styxroom.embedded";

export type EmbedMode = "mac" | "overlay" | "native";
const MODES: readonly EmbedMode[] = ["mac", "overlay", "native"];

/** What the desktop sends: how much room to make on each side (CSS pixels), whether its sidebar is collapsed, dark/light */
export type EmbedHost = {
  insetLeft: number;
  insetRight: number;
  roomsCollapsed: boolean;
  theme: "dark" | "light";
};

function isMode(value: unknown): value is EmbedMode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

/** Whether this page is embedded in someone else's desktop main window, and which titlebar kind if so (undefined in a browser and on a local page) */
export function readEmbedMode(
  location: Pick<Location, "search"> = window.location,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeSessionStorage(),
): EmbedMode | undefined {
  const fromUrl = new URLSearchParams(location.search).get(EMBED_PARAM);
  if (isMode(fromUrl)) {
    try {
      storage?.setItem(STORAGE_KEY, fromUrl);
    } catch {
      // Cannot be stored: the page just stops counting as embedded once it drops the query parameter itself
    }
    return fromUrl;
  }
  try {
    const stored = storage?.getItem(STORAGE_KEY);
    return isMode(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

function safeSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Re-check the shape of the numbers the desktop sent */
export function parseEmbedHost(value: unknown): EmbedHost | undefined {
  if (!value || typeof value !== "object") return undefined;
  const host = value as Record<string, unknown>;
  const inset = (input: unknown) =>
    typeof input === "number" && Number.isFinite(input) && input >= 0 && input <= 400
      ? Math.round(input)
      : undefined;
  const insetLeft = inset(host.insetLeft);
  const insetRight = inset(host.insetRight);
  if (insetLeft === undefined || insetRight === undefined) return undefined;
  if (typeof host.roomsCollapsed !== "boolean") return undefined;
  if (host.theme !== "dark" && host.theme !== "light") return undefined;
  return { insetLeft, insetRight, roomsCollapsed: host.roomsCollapsed, theme: host.theme };
}

let mode: EmbedMode | undefined | null = null;

/** Which titlebar kind, when embedded; read once when the page loads */
export function embedMode(): EmbedMode | undefined {
  if (mode === null) {
    // A page with a preload is the desktop's own local page: it does not count as embedded even with the parameter on the URL
    mode =
      typeof window === "undefined" ||
      (window as { styxroomDesktop?: unknown }).styxroomDesktop !== undefined
        ? undefined
        : readEmbedMode();
  }
  return mode;
}

/** For tests: re-read under a different situation */
export function resetEmbedModeForTest(next?: EmbedMode): void {
  mode = next ?? null;
}

/**
 * Mark html as early as possible (before the page first paints), so it does not lay out once with
 * a sidebar and then jump; a native titlebar (the system's own titlebar) needs no room and no drag
 * area, so only data-embedded is marked
 */
export function applyEmbedMarks(root: HTMLElement = document.documentElement): void {
  const current = embedMode();
  if (!current) return;
  root.dataset.embedded = "";
  if (current === "native") return;
  root.dataset.titlebar = current;
  // How much room to make waits for the desktop; until then do not use the full-window defaults (78px, 138px) — this page usually does not reach the far left of the window
  root.style.setProperty("--titlebar-inset-left", "0px");
  root.style.setProperty("--titlebar-inset-right", "0px");
}

/** The room-to-make data from the desktop: what was sent before the page came up sits in window.__styxroomHost; later ones arrive as events */
export function useEmbedHost(): EmbedHost | undefined {
  const embedded = Boolean(embedMode());
  const [host, setHost] = useState<EmbedHost | undefined>(() =>
    embedded ? parseEmbedHost((window as { __styxroomHost?: unknown }).__styxroomHost) : undefined,
  );
  useEffect(() => {
    if (!embedded) return;
    const onHost = (event: Event) => {
      const next = parseEmbedHost((event as CustomEvent<unknown>).detail);
      if (next) setHost(next);
    };
    window.addEventListener("styxroom:host", onHost);
    // One that arrived just before the page attached its listener
    const early = parseEmbedHost((window as { __styxroomHost?: unknown }).__styxroomHost);
    if (early) setHost(early);
    return () => window.removeEventListener("styxroom:host", onHost);
  }, [embedded]);
  useEffect(() => {
    if (!host) return;
    const root = document.documentElement;
    root.style.setProperty("--titlebar-inset-left", `${host.insetLeft}px`);
    root.style.setProperty("--titlebar-inset-right", `${host.insetRight}px`);
  }, [host]);
  return host;
}
