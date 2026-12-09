// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEmbedMarks,
  embedMode,
  parseEmbedHost,
  readEmbedMode,
  resetEmbedModeForTest,
  useEmbedHost,
} from "./embed-mode";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

afterEach(() => {
  resetEmbedModeForTest();
  const root = document.documentElement;
  delete root.dataset.embedded;
  delete root.dataset.titlebar;
  root.style.removeProperty("--titlebar-inset-left");
  root.style.removeProperty("--titlebar-inset-right");
  delete (window as { __styxroomHost?: unknown }).__styxroomHost;
  delete window.styxroomDesktop;
  sessionStorage.clear();
});

describe("readEmbedMode", () => {
  it("a parameter on the URL means embedded, recorded in this page's sessionStorage; still counts as embedded after the page drops the parameter itself", () => {
    const storage = memoryStorage();
    expect(readEmbedMode({ search: "?styxroom-embed=mac" }, storage)).toBe("mac");
    expect(storage.data.get("styxroom.embedded")).toBe("mac");
    expect(readEmbedMode({ search: "" }, storage)).toBe("mac");
  });

  it("an unknown value, or opening directly in a browser, does not count as embedded", () => {
    expect(readEmbedMode({ search: "?styxroom-embed=evil" }, memoryStorage())).toBeUndefined();
    expect(readEmbedMode({ search: "" }, memoryStorage())).toBeUndefined();
    expect(
      readEmbedMode({ search: "" }, memoryStorage({ "styxroom.embedded": "nope" })),
    ).toBeUndefined();
    // Cannot be stored (private mode): a parameter on the URL still counts
    const broken = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readEmbedMode({ search: "?styxroom-embed=overlay" }, broken)).toBe("overlay");
  });
});

describe("parseEmbedHost", () => {
  it("only accepts the right shape: room to make 0-400 pixels, sidebar collapsed or not, dark/light", () => {
    expect(
      parseEmbedHost({ insetLeft: 78.4, insetRight: 0, roomsCollapsed: true, theme: "dark" }),
    ).toEqual({ insetLeft: 78, insetRight: 0, roomsCollapsed: true, theme: "dark" });
    expect(parseEmbedHost(null)).toBeUndefined();
    expect(
      parseEmbedHost({ insetLeft: -1, insetRight: 0, roomsCollapsed: true, theme: "dark" }),
    ).toBeUndefined();
    expect(
      parseEmbedHost({ insetLeft: 0, insetRight: 9999, roomsCollapsed: true, theme: "dark" }),
    ).toBeUndefined();
    expect(
      parseEmbedHost({ insetLeft: 0, insetRight: 0, roomsCollapsed: "yes", theme: "dark" }),
    ).toBeUndefined();
    expect(
      parseEmbedHost({ insetLeft: 0, insetRight: 0, roomsCollapsed: false, theme: "blue" }),
    ).toBeUndefined();
  });
});

describe("an embedded page", () => {
  it("marks html: data-embedded, the titlebar mode; room to make starts at 0 until the desktop sends it", () => {
    resetEmbedModeForTest("mac");
    applyEmbedMarks();
    const root = document.documentElement;
    expect(root.dataset.embedded).toBe("");
    expect(root.dataset.titlebar).toBe("mac");
    expect(root.style.getPropertyValue("--titlebar-inset-left")).toBe("0px");
    expect(root.style.getPropertyValue("--titlebar-inset-right")).toBe("0px");
  });

  it("the system's own titlebar (native) needs no room and no drag area: only data-embedded is marked", () => {
    resetEmbedModeForTest("native");
    applyEmbedMarks();
    expect(document.documentElement.dataset.embedded).toBe("");
    expect(document.documentElement.dataset.titlebar).toBeUndefined();
  });

  it("marks nothing when not embedded", () => {
    applyEmbedMarks();
    expect(document.documentElement.dataset.embedded).toBeUndefined();
  });

  it("a page with a preload is the desktop's own local page: a parameter on the URL does not count as embedded", () => {
    window.styxroomDesktop = {} as never;
    window.history.replaceState(null, "", "/?styxroom-embed=mac");
    expect(embedMode()).toBeUndefined();
    window.history.replaceState(null, "", "/");
  });

  it("room-to-make data from the desktop: what was sent before the page came up is read from window.__styxroomHost, later ones arrive as events; wrong shapes are dropped", () => {
    resetEmbedModeForTest("mac");
    (window as { __styxroomHost?: unknown }).__styxroomHost = {
      insetLeft: 78,
      insetRight: 0,
      roomsCollapsed: true,
      theme: "dark",
    };
    const { result } = renderHook(() => useEmbedHost());
    expect(result.current).toEqual({
      insetLeft: 78,
      insetRight: 0,
      roomsCollapsed: true,
      theme: "dark",
    });
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--titlebar-inset-left")).toBe("78px");
    act(() => {
      window.dispatchEvent(
        new CustomEvent("styxroom:host", {
          detail: { insetLeft: 0, insetRight: 12, roomsCollapsed: false, theme: "light" },
        }),
      );
    });
    expect(result.current?.theme).toBe("light");
    expect(root.style.getPropertyValue("--titlebar-inset-left")).toBe("0px");
    expect(root.style.getPropertyValue("--titlebar-inset-right")).toBe("12px");
    act(() => {
      window.dispatchEvent(new CustomEvent("styxroom:host", { detail: { insetLeft: "x" } }));
    });
    expect(result.current?.theme).toBe("light");
  });

  it("not embedded: does not listen for the desktop's events", () => {
    const { result } = renderHook(() => useEmbedHost());
    act(() => {
      window.dispatchEvent(
        new CustomEvent("styxroom:host", {
          detail: { insetLeft: 0, insetRight: 0, roomsCollapsed: false, theme: "dark" },
        }),
      );
    });
    expect(result.current).toBeUndefined();
  });
});
