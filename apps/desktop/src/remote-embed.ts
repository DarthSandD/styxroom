/**
 * Someone else's room opened inside the main window: one WebContentsView per server hangs off the
 * main window, placed over the block the local page left on its right (the sidebar stays local, so
 * switching back and forth is easy). Only pure functions live here, for easy unit tests; the parts
 * that talk to Electron are in main.ts.
 *
 * - The local page (with preload) reports the position of the block it left (EmbedFrame) to the
 *   main process, which places the view accordingly; when a local dialog, menu or drawer covers
 *   the block it reports obscured, and the main process hides the view first (a native view always
 *   sits above the web page, so without hiding it the local dialog would be blocked).
 * - The other side's page (no preload, same REMOTE_PARTITION as a standalone window) carries
 *   `?styxroom-embed=<titlebar mode>` on its URL: a new web version seeing it does not draw its
 *   own left room list and makes room in the top bar for the main window's titlebar (see web's
 *   embed-mode.ts); an old web version that does not know the parameter shows the whole page as
 *   usual (with its own sidebar) — still usable in the main window, just with two sidebars.
 * - Main process -> other side's page only sends a few numbers (how much room on each side,
 *   whether the sidebar is collapsed, dark/light), via executeJavaScript dispatching a
 *   `styxroom:host` event; other side's page -> main process still goes through console logs
 *   (remote-rooms.ts), with one extra kind, `sidebar` (the other side's top bar "Collapse sidebar"
 *   button: it toggles the local sidebar). The local page cannot read anything of the other side's
 *   page.
 */
import type { TitlebarMode } from "./titlebar.js";

/** The parameter on the other side's page URL: its value is the main window's titlebar mode */
export const EMBED_PARAM = "styxroom-embed";
/** The width the macOS red/yellow/green buttons take up (matches --titlebar-inset-left in the web's desktop-titlebar.css) */
export const MAC_TRAFFIC_LIGHTS_WIDTH = 78;
/** Upper bound on positions and sizes (CSS pixels): anything larger counts as a page error */
const MAX_PX = 100_000;

/** The position of the block the local page reported (in the local page's CSS pixels), plus what placing the view and making room for the other page needs */
export type EmbedFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The local page's viewport size: when the window resizes, estimate from the right/bottom margins first instead of waiting for a fresh report */
  viewportWidth: number;
  viewportHeight: number;
  /** A local dialog, menu or drawer covers this block: hide the view first */
  obscured: boolean;
  /** The local sidebar is collapsed (the other side's top bar "Collapse sidebar" button shows as pressed) */
  roomsCollapsed: boolean;
  /** The width the local page leaves at the top right for the system window buttons (Windows / Linux overlay), CSS pixels */
  insetRight: number;
  /** The local page's current dark/light theme: the other page follows it */
  theme: "dark" | "light";
};

function px(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_PX
    ? value
    : undefined;
}

/** Validate the position the local page sent: a wrong field discards the whole thing (returns undefined); null means "there is no such block right now" */
export function parseEmbedFrame(input: unknown): EmbedFrame | null | undefined {
  if (input === null) return null;
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const value = input as Record<string, unknown>;
  const x = px(value.x);
  const y = px(value.y);
  const width = px(value.width);
  const height = px(value.height);
  const viewportWidth = px(value.viewportWidth);
  const viewportHeight = px(value.viewportHeight);
  const insetRight = px(value.insetRight ?? 0);
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    viewportWidth === undefined ||
    viewportHeight === undefined ||
    insetRight === undefined ||
    width < 0 ||
    height < 0 ||
    insetRight < 0
  )
    return undefined;
  if (typeof value.obscured !== "boolean" || typeof value.roomsCollapsed !== "boolean")
    return undefined;
  if (value.theme !== "dark" && value.theme !== "light") return undefined;
  return {
    x,
    y,
    width,
    height,
    viewportWidth,
    viewportHeight,
    obscured: value.obscured,
    roomsCollapsed: value.roomsCollapsed,
    insetRight,
    theme: value.theme,
  };
}

export type Rect = { x: number; y: number; width: number; height: number };

/**
 * Where the view goes (window content-area coordinates, DIP): the local page's reported position
 * times its zoom. Just after a window resize, before the page reports again, estimate the width
 * and height from the last reported right/bottom margins and the new content size (the block hugs
 * the right and bottom edges), so it does not lag one step behind
 */
export function embedBounds(
  frame: EmbedFrame,
  zoom: number,
  content: { width: number; height: number },
): Rect {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const right = Math.max(0, frame.viewportWidth - frame.x - frame.width) * scale;
  const bottom = Math.max(0, frame.viewportHeight - frame.y - frame.height) * scale;
  const x = Math.max(0, Math.round(frame.x * scale));
  const y = Math.max(0, Math.round(frame.y * scale));
  return {
    x,
    y,
    width: Math.max(0, Math.round(content.width - right) - x),
    height: Math.max(0, Math.round(content.height - bottom) - y),
  };
}

/** Add the embed parameter to the other side's page URL (room and invite token in the hash stay untouched) */
export function embedUrl(url: string, mode: TitlebarMode): string {
  const parsed = new URL(url);
  parsed.searchParams.set(EMBED_PARAM, mode);
  return parsed.toString();
}

/** Strip the embed parameter: used when comparing "already on this address" and when storing "the last opened address" */
export function withoutEmbedParam(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!parsed.searchParams.has(EMBED_PARAM)) return url;
  parsed.searchParams.delete(EMBED_PARAM);
  return parsed.toString();
}

/** Whether two URLs are the same page (ignoring the embed parameter and a trailing / that may or may not be there) */
export function sameRemotePage(a: string, b: string): boolean {
  const normalize = (url: string) => {
    try {
      const parsed = new URL(withoutEmbedParam(url));
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}${parsed.hash}`;
    } catch {
      return url;
    }
  };
  return normalize(a) === normalize(b);
}

/**
 * An embedded page navigating to target: already on the same page (same path, same query
 * parameters) means only the hash changes, so that when the other page has itself dropped the
 * embed parameter from its URL, the new URL carrying the parameter is not treated as a different
 * page and reloaded whole (returning the same value as current means no navigation); a different
 * page (an error page, another path after login) loads target with the embed parameter
 */
export function embedNavigateUrl(current: string, target: string, mode: TitlebarMode): string {
  try {
    const from = new URL(withoutEmbedParam(current));
    const to = new URL(withoutEmbedParam(target));
    if (
      from.origin === to.origin &&
      from.pathname.replace(/\/+$/, "") === to.pathname.replace(/\/+$/, "") &&
      from.search === to.search
    ) {
      // No room specified (only the server address was given): already on this page means stay put — dropping the hash would reload the whole page
      if (!to.hash) return current;
      const next = new URL(current);
      next.hash = to.hash;
      return next.toString();
    }
  } catch {
    // The current address is not http(s) (an error page): load the whole page
  }
  return embedUrl(target, mode);
}

/** The few numbers handed to the other side's page (all in the other page's CSS pixels) */
export type EmbedHostDetail = {
  /** How much room to make on the left for the macOS red/yellow/green buttons: only when the local sidebar is collapsed and the block reaches the far left of the window */
  insetLeft: number;
  /** How much room to make on the right for the Windows / Linux system window buttons */
  insetRight: number;
  roomsCollapsed: boolean;
  theme: "dark" | "light";
};

/**
 * Work out how much room the other page must make, from the block's position: hostZoom is the
 * local page's zoom, embedZoom is the other page's zoom (when someone zooms in or out on the other
 * page, the CSS pixels to make room change with it)
 */
export function embedHostDetail(input: {
  frame: EmbedFrame;
  mode: TitlebarMode;
  fullscreen: boolean;
  hostZoom: number;
  embedZoom: number;
}): EmbedHostDetail {
  const host = Number.isFinite(input.hostZoom) && input.hostZoom > 0 ? input.hostZoom : 1;
  const embed = Number.isFinite(input.embedZoom) && input.embedZoom > 0 ? input.embedZoom : 1;
  const left =
    input.mode === "mac" && !input.fullscreen
      ? Math.max(0, MAC_TRAFFIC_LIGHTS_WIDTH - input.frame.x * host)
      : 0;
  const right = input.mode === "overlay" ? input.frame.insetRight * host : 0;
  return {
    insetLeft: Math.round(left / embed),
    insetRight: Math.round(right / embed),
    roomsCollapsed: input.frame.roomsCollapsed,
    theme: input.frame.theme,
  };
}

/**
 * The script sent to the other page: recorded in window.__styxroomHost (so a page that has not
 * attached its listener yet reads it when it comes up), then an event is dispatched. Only validated
 * numbers, booleans and the two fixed words are concatenated — never any string from the page
 */
export function embedHostScript(detail: EmbedHostDetail): string {
  const safe = {
    insetLeft: Number.isFinite(detail.insetLeft) ? Math.max(0, Math.round(detail.insetLeft)) : 0,
    insetRight: Number.isFinite(detail.insetRight) ? Math.max(0, Math.round(detail.insetRight)) : 0,
    roomsCollapsed: detail.roomsCollapsed === true,
    theme: detail.theme === "dark" ? "dark" : "light",
  };
  const json = JSON.stringify(safe);
  return `(() => { window.__styxroomHost = ${json}; window.dispatchEvent(new CustomEvent("styxroom:host", { detail: ${json} })); })();`;
}
