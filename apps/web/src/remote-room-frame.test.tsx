// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopRemoteApi } from "./desktop-bridge";
import { RemoteRoomFrame, frameObscured, remoteFrameLabel } from "./remote-room-frame";

function box(element: Element, rect: { left: number; top: number; width: number; height: number }) {
  element.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => undefined,
    }) as DOMRect;
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("frameObscured", () => {
  it("only counts when a local dialog or menu covers the block; not touching, invisible, or inside the block do not count; tooltips do not count", () => {
    const frame = document.createElement("div");
    box(frame, { left: 260, top: 0, width: 700, height: 600 });
    document.body.append(frame);
    expect(frameObscured(frame)).toBe(false);

    // The sidebar context menu stays inside the sidebar: does not block
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    box(menu, { left: 20, top: 100, width: 200, height: 160 });
    document.body.append(menu);
    expect(frameObscured(frame)).toBe(false);
    // The menu reaches into the block: blocks
    box(menu, { left: 200, top: 100, width: 200, height: 160 });
    expect(frameObscured(frame)).toBe(true);
    menu.remove();

    // A hover tooltip does not count: something that flashes past should not make the other page flicker
    const tooltip = document.createElement("div");
    tooltip.setAttribute("role", "tooltip");
    box(tooltip, { left: 240, top: 10, width: 200, height: 30 });
    document.body.append(tooltip);
    expect(frameObscured(frame)).toBe(false);

    // A dialog: blocks; one with no measurable size (not shown) does not count
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    box(dialog, { left: 0, top: 0, width: 0, height: 0 });
    document.body.append(dialog);
    expect(frameObscured(frame)).toBe(false);
    box(dialog, { left: 300, top: 100, width: 400, height: 300 });
    expect(frameObscured(frame)).toBe(true);
    dialog.remove();

    // Inside the block does not count (the block is empty anyway; defensive)
    const inner = document.createElement("div");
    inner.className = "panel-scrim";
    box(inner, { left: 260, top: 0, width: 700, height: 600 });
    frame.append(inner);
    expect(frameObscured(frame)).toBe(false);
  });
});

describe("RemoteRoomFrame", () => {
  it("reports its position to the desktop on mount, null on unmount; the screen reader announces whose room, and which one", () => {
    // jsdom has no ResizeObserver
    const observed: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {}
      },
    );
    const frame = vi.fn();
    const remote = { frame } as unknown as DesktopRemoteApi;
    document.documentElement.dataset.theme = "dark";
    const { container, unmount } = render(
      <RemoteRoomFrame remote={remote} roomsCollapsed={false} label="小明的 Styx 上的 # 评审" />,
    );
    const element = container.querySelector(".remote-room-frame")!;
    expect(element.getAttribute("role")).toBe("region");
    expect(element.getAttribute("aria-label")).toBe("小明的 Styx 上的 # 评审");
    expect(frame).toHaveBeenCalledTimes(1);
    expect(observed).toContain(element);
    expect(frame.mock.calls[0]![0]).toMatchObject({
      obscured: false,
      roomsCollapsed: false,
      insetRight: 0,
      theme: "dark",
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    unmount();
    expect(frame).toHaveBeenLastCalledWith(null);
    delete document.documentElement.dataset.theme;
  });

  it("label: the room name when known, only the server when not", () => {
    expect(remoteFrameLabel("评审", "小明的 Styx")).toBe("小明的 Styx 上的 # 评审");
    expect(remoteFrameLabel(undefined, "10.0.0.2:8787")).toBe("10.0.0.2:8787 上的房间");
  });
});
