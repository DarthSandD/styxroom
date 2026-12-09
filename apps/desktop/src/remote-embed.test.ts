import { describe, expect, it } from "vitest";
import {
  EMBED_PARAM,
  embedBounds,
  embedHostDetail,
  embedHostScript,
  embedNavigateUrl,
  embedUrl,
  parseEmbedFrame,
  sameRemotePage,
  withoutEmbedParam,
  type EmbedFrame,
} from "./remote-embed.js";

const frame = (patch: Partial<EmbedFrame> = {}): EmbedFrame => ({
  x: 260,
  y: 0,
  width: 940,
  height: 760,
  viewportWidth: 1200,
  viewportHeight: 800,
  obscured: false,
  roomsCollapsed: false,
  insetRight: 0,
  theme: "light",
  ...patch,
});

describe("parseEmbedFrame", () => {
  it('accepts the position the local page reported when the shape is right; null means "there is no such block right now"', () => {
    expect(parseEmbedFrame(frame())).toEqual(frame());
    expect(parseEmbedFrame(null)).toBeNull();
    // An old page without insetRight: treated as 0
    const { insetRight: _drop, ...noInset } = frame();
    void _drop;
    expect(parseEmbedFrame(noInset)).toEqual(frame());
  });

  it("a wrong shape discards the whole thing: not a number, too large, negative width/height, unknown theme", () => {
    expect(parseEmbedFrame(undefined)).toBeUndefined();
    expect(parseEmbedFrame([1, 2])).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), x: "260" })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), width: Number.NaN })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), height: -1 })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), viewportWidth: 1e9 })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), insetRight: -5 })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), obscured: "no" })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), roomsCollapsed: 1 })).toBeUndefined();
    expect(parseEmbedFrame({ ...frame(), theme: "blue" })).toBeUndefined();
  });
});

describe("embedBounds", () => {
  it("the local page's CSS pixels times the zoom, placed in the window content area", () => {
    expect(embedBounds(frame(), 1, { width: 1200, height: 800 })).toEqual({
      x: 260,
      y: 0,
      width: 940,
      height: 760,
    });
    // The local page zoomed to 125%: it reports shrunken CSS pixels, multiplied back when placing
    expect(
      embedBounds(
        frame({ x: 208, width: 752, height: 608, viewportWidth: 960, viewportHeight: 640 }),
        1.25,
        { width: 1200, height: 800 },
      ),
    ).toEqual({ x: 260, y: 0, width: 940, height: 760 });
  });

  it("window just resized, page has not reported again: estimated from the last right/bottom margins, without lagging", () => {
    // The block hugs the right edge (right margin 0) with 40 left at the bottom for the status bar: wider/taller window, wider/taller block
    expect(embedBounds(frame(), 1, { width: 1400, height: 900 })).toEqual({
      x: 260,
      y: 0,
      width: 1140,
      height: 860,
    });
    // The window shrank narrower than the left edge: width and height never go negative
    expect(embedBounds(frame(), 1, { width: 200, height: 20 })).toEqual({
      x: 260,
      y: 0,
      width: 0,
      height: 0,
    });
  });

  it("a nonsensical zoom counts as 1", () => {
    expect(embedBounds(frame(), 0, { width: 1200, height: 800 }).x).toBe(260);
    expect(embedBounds(frame(), Number.NaN, { width: 1200, height: 800 }).x).toBe(260);
  });
});

describe("the other page's URL", () => {
  it("adds the embed parameter; the room and invite token in the hash stay untouched", () => {
    const url = embedUrl("http://10.0.0.2:8787/#kx001?invite=abc", "mac");
    expect(new URL(url).searchParams.get(EMBED_PARAM)).toBe("mac");
    expect(new URL(url).hash).toBe("#kx001?invite=abc");
    expect(withoutEmbedParam(url)).toBe("http://10.0.0.2:8787/#kx001?invite=abc");
    expect(withoutEmbedParam("not a url")).toBe("not a url");
    expect(withoutEmbedParam("http://a:1/?x=1")).toBe("http://a:1/?x=1");
  });

  it("same page: ignores the embed parameter and a trailing /; a different room is not the same page", () => {
    expect(sameRemotePage("http://a:1/?styxroom-embed=mac#r1", "http://a:1#r1")).toBe(true);
    expect(sameRemotePage("http://a:1/#r1", "http://a:1/#r2")).toBe(false);
    expect(sameRemotePage("http://a:1/", "http://b:1/")).toBe(false);
  });

  it("an embedded page switching rooms only changes the hash, without a full reload; no room specified means stay put; only a different page (an error page) loads whole", () => {
    const current = "http://a:1/?styxroom-embed=mac#r1";
    expect(embedNavigateUrl(current, "http://a:1/#r2", "mac")).toBe(
      "http://a:1/?styxroom-embed=mac#r2",
    );
    // The other page dropped the parameter from its own URL: still only the hash changes, not a full reload because the parameter is back
    expect(embedNavigateUrl("http://a:1/#r1", "http://a:1/#r2", "mac")).toBe("http://a:1/#r2");
    expect(embedNavigateUrl(current, "http://a:1/", "mac")).toBe(current);
    expect(embedNavigateUrl("data:text/html,x", "http://a:1/#r2", "mac")).toBe(
      "http://a:1/?styxroom-embed=mac#r2",
    );
    expect(embedNavigateUrl("http://a:1/login", "http://a:1/#r2", "overlay")).toBe(
      "http://a:1/?styxroom-embed=overlay#r2",
    );
  });
});

describe("room to make for the other page", () => {
  it("macOS: room for the red/yellow/green buttons only when the block reaches the far left of the window (sidebar collapsed); none in fullscreen", () => {
    const base = { mode: "mac" as const, fullscreen: false, hostZoom: 1, embedZoom: 1 };
    expect(embedHostDetail({ ...base, frame: frame() })).toEqual({
      insetLeft: 0,
      insetRight: 0,
      roomsCollapsed: false,
      theme: "light",
    });
    expect(
      embedHostDetail({ ...base, frame: frame({ x: 0, roomsCollapsed: true, theme: "dark" }) }),
    ).toEqual({ insetLeft: 78, insetRight: 0, roomsCollapsed: true, theme: "dark" });
    expect(embedHostDetail({ ...base, fullscreen: true, frame: frame({ x: 0 }) }).insetLeft).toBe(
      0,
    );
    // The other page zoomed itself to 200%: the CSS pixels to make room halve
    expect(embedHostDetail({ ...base, embedZoom: 2, frame: frame({ x: 0 }) }).insetLeft).toBe(39);
  });

  it("Windows / Linux: the right side makes the width the local page reported for the system buttons, converted by both zooms", () => {
    const detail = embedHostDetail({
      mode: "overlay",
      fullscreen: false,
      hostZoom: 1.25,
      embedZoom: 1,
      frame: frame({ insetRight: 110.4 }),
    });
    expect(detail).toMatchObject({ insetLeft: 0, insetRight: 138 });
    expect(
      embedHostDetail({
        mode: "native",
        fullscreen: false,
        hostZoom: 1,
        embedZoom: 1,
        frame: frame({ x: 0, insetRight: 138 }),
      }),
    ).toMatchObject({ insetLeft: 0, insetRight: 0 });
  });

  it("the script sent to the other page only concatenates numbers, booleans and the two fixed words", () => {
    const script = embedHostScript({
      insetLeft: 78,
      insetRight: Number.NaN,
      roomsCollapsed: "yes" as unknown as boolean,
      theme: '"</script><script>alert(1)//' as "dark",
    });
    expect(script).toContain(
      '{"insetLeft":78,"insetRight":0,"roomsCollapsed":false,"theme":"light"}',
    );
    expect(script).not.toContain("alert");
    expect(script).toContain('new CustomEvent("styxroom:host"');
  });
});
