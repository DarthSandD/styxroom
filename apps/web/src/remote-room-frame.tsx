/**
 * When someone else's room shows on the right of the main window, the local page leaves a block
 * there: the desktop puts the other side's page (a separate WebContentsView, no preload, no access
 * to local capabilities) on top of it. The block itself is empty; it only reports its position to
 * the desktop:
 * - when its position or size changes (window resize, sidebar dragged wider or collapsed, UI zoom)
 *   it reports once, at most once per frame;
 * - when a local dialog, menu, dropdown or drawer covers it, it reports obscured: the native view
 *   always sits above the web page, so without hiding it the local dialog would be blocked, so the
 *   desktop hides the other side's page first and shows it again when the dialog closes (while
 *   hidden, the empty background shows here). Hover tooltips and bottom-right notifications do not
 *   count (something that flashes past should not make the other page flicker); the bit covered by
 *   them cannot be seen;
 * - on unmount it reports null.
 * The local page cannot read anything of the other side's page from here.
 */
import { useEffect, useRef } from "react";
import type { DesktopRemoteApi, DesktopRemoteFrame } from "./desktop-bridge";
import { t } from "./i18n";
import "./styles/remote-room-frame.css";

/** Local overlays that must hide the other side's page when they cover this block (tooltips and notifications do not count) */
export const REMOTE_FRAME_OVERLAYS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  "dialog[open]",
  '[role="menu"]',
  '[role="listbox"]',
  ".panel-scrim",
  ".rooms-panel.mobile-open",
  ".app-dialog-layer",
  ".file-preview-backdrop",
  ".attachment-lightbox",
  ".sheet-panel",
].join(", ");

type Rect = { left: number; top: number; right: number; bottom: number };

function intersects(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function shown(element: Element): boolean {
  const check = (element as Element & { checkVisibility?: (options?: object) => boolean })
    .checkVisibility;
  if (typeof check !== "function") return true;
  return check.call(element, { checkVisibilityCSS: true, visibilityProperty: true });
}

/** Whether a local overlay covers this block */
export function frameObscured(frame: Element, root: ParentNode = document): boolean {
  const rect = frame.getBoundingClientRect();
  for (const element of root.querySelectorAll(REMOTE_FRAME_OVERLAYS)) {
    if (frame.contains(element)) continue;
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (intersects(box, rect) && shown(element)) return true;
  }
  return false;
}

/** The width left at the top right for the system window buttons (Windows / Linux overlay; see desktop-titlebar.css) */
function insetRight(): number {
  const value = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--titlebar-inset-right"),
  );
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function RemoteRoomFrame({
  remote,
  roomsCollapsed,
  label,
}: {
  remote: DesktopRemoteApi;
  /** The local sidebar is collapsed: the other side's top bar "Collapse sidebar" button shows as not pressed */
  roomsCollapsed: boolean;
  /** What a screen reader announces: whose room, and which one, is shown here */
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const collapsedRef = useRef(roomsCollapsed);
  collapsedRef.current = roomsCollapsed;
  const scheduleRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const element = ref.current;
    const report = remote.frame;
    if (!element || !report) return;
    let frame = 0;
    let last = "";
    const send = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const next: DesktopRemoteFrame = {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        obscured: frameObscured(element),
        roomsCollapsed: collapsedRef.current,
        insetRight: insetRight(),
        theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      };
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      report(next);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(send);
    };
    scheduleRef.current = schedule;
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    resize.observe(document.documentElement);
    // Dialogs and menus opening and closing (nodes added/removed, open / class / hidden changed) and theme changes
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "class", "hidden", "data-theme"],
    });
    mutations.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-fullscreen"],
    });
    window.addEventListener("resize", schedule);
    // The first report does not wait for the next frame: the desktop places it sooner
    send();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scheduleRef.current = () => undefined;
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      report(null);
    };
  }, [remote]);

  // Sidebar collapsed / expanded: the position moves with it, and the button's pressed look follows
  useEffect(() => scheduleRef.current(), [roomsCollapsed]);

  return <div ref={ref} className="remote-room-frame" role="region" aria-label={label} />;
}

/** The name of the block a screen reader announces */
export function remoteFrameLabel(roomName: string | undefined, serverName: string): string {
  return roomName
    ? t("{0} 上的 # {1}", { 0: serverName, 1: roomName })
    : t("{0} 上的房间", { 0: serverName });
}
