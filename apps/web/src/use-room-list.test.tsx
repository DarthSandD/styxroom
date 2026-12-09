// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetaResponse, RoomSummary } from "@styxroom/protocol";
import type { ReadStateApi } from "./read-state";
import type { RemoteGuestRoom } from "./remote-servers-model";
import { useRoomList } from "./use-room-list";

const at = (minutesAgo: number) =>
  new Date(Date.parse("2026-12-07T12:00:00Z") - minutesAgo * 60_000).toISOString();

const room = (id: string, minutesAgo: number): RoomSummary =>
  ({
    id,
    name: id,
    createdAt: at(600),
    lastActivityAt: at(minutesAgo),
    onlineCount: 0,
    latestSeq: 0,
  }) as RoomSummary;

const guest = (id: string, minutesAgo: number): RemoteGuestRoom => ({
  kind: "remote",
  id: `remote:http://x:1#${id}`,
  origin: "http://x:1",
  host: "x:1",
  serverName: "小明的 Styx",
  open: true,
  window: true,
  reportedAt: undefined,
  stale: undefined,
  room: {
    id,
    name: id,
    unread: false,
    mention: false,
    attention: 0,
    running: 0,
    current: false,
    lastActivityAt: at(minutesAgo),
  },
});

const meta = { name: "Styx" } as MetaResponse;
const setError = vi.fn();
const readState = {
  readSeqs: {},
  advance: vi.fn(),
  sync: vi.fn(async () => undefined),
} as unknown as ReadStateApi;

type Props = { remote?: readonly RemoteGuestRoom[]; remoteReady?: boolean };

/** What the rooms fetch returns: a set of rooms, or a Promise that arrives when the test decides */
function installRooms(response: RoomSummary[] | Promise<RoomSummary[]> | Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/rooms?includeArchived")) {
        if (response instanceof Response) return response;
        return new Response(JSON.stringify({ rooms: await response }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${String(input)}`);
    }),
  );
}

function renderList(initial: Props) {
  return renderHook(
    (props: Props) =>
      useRoomList({
        base: "http://styx",
        authToken: "token",
        meta,
        isOwner: true,
        username: "rd",
        latestSeqRef: { current: 0 },
        readState,
        setError,
        ...props,
      }),
    { initialProps: initial },
  );
}

const ids = (list: readonly { id: string }[]) => list.map((entry) => entry.id);
/** A list element that is neither hovered nor focused from within */
const detached = () => document.createElement("div");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setError.mockClear();
});

describe("useRoomList freezing order: the mouse is already in the list before all the data arrives", () => {
  it("local rooms not yet here, remote rooms already here: do not record the remote half as the frozen order; freeze once local rooms arrive, in the merged activity order", async () => {
    let arrive: (rooms: RoomSummary[]) => void = () => undefined;
    installRooms(new Promise<RoomSummary[]>((resolve) => (arrive = resolve)));
    const r1 = "remote:http://x:1#r1";
    const r2 = "remote:http://x:1#r2";
    const { result, rerender } = renderList({
      remote: [guest("r1", 40), guest("r2", 50)],
      remoteReady: true,
    });
    await waitFor(() => expect(ids(result.current.sidebarRooms.others)).toEqual([r1, r2]));
    act(() => result.current.freezeRoomList());
    // Not frozen: a remote room with a new message still re-sorts by activity
    rerender({ remote: [guest("r1", 40), guest("r2", 1)], remoteReady: true });
    expect(ids(result.current.sidebarRooms.others)).toEqual([r2, r1]);

    // Local rooms arrived (a and b both older than r2, newer than r1): the mouse is still in the list, so freeze in the merged order
    act(() => arrive([room("a", 3), room("b", 30)]));
    await waitFor(() =>
      expect(ids(result.current.sidebarRooms.others)).toEqual([r2, "a", "b", r1]),
    );
    rerender({ remote: [guest("r1", 0), guest("r2", 1)], remoteReady: true });
    expect(ids(result.current.sidebarRooms.others)).toEqual([r2, "a", "b", r1]);
    // After moving away, re-sort by activity
    act(() => result.current.thawRoomList(detached()));
    expect(ids(result.current.sidebarRooms.others)).toEqual([r1, r2, "a", "b"]);
  });

  it("a stray event (a functional update like room.activity) arrives before the full set: it does not count as arrived, still no freeze", async () => {
    let arrive: (rooms: RoomSummary[]) => void = () => undefined;
    installRooms(new Promise<RoomSummary[]>((resolve) => (arrive = resolve)));
    const r1 = "remote:http://x:1#r1";
    const { result, rerender } = renderList({ remote: [guest("r1", 40)], remoteReady: true });
    await waitFor(() => expect(ids(result.current.sidebarRooms.others)).toEqual([r1]));
    act(() => result.current.freezeRoomList());
    // As soon as the page connects, its own online status brings a room.activity (a functional update): the full set has not arrived yet
    act(() => result.current.setRooms((current) => [...current, room("c", 2)]));
    expect(ids(result.current.sidebarRooms.others)).toEqual(["c", r1]);
    // Not frozen: a remote room with a new message still moves to the front
    rerender({ remote: [guest("r1", 1)], remoteReady: true });
    expect(ids(result.current.sidebarRooms.others)).toEqual([r1, "c"]);

    // The full set arrived (replacing the stray one): the mouse is still in the list, so freeze in the merged order
    act(() => arrive([room("a", 3), room("b", 30)]));
    await waitFor(() => expect(ids(result.current.sidebarRooms.others)).toEqual([r1, "a", "b"]));
    rerender({ remote: [guest("r1", 90)], remoteReady: true });
    expect(ids(result.current.sidebarRooms.others)).toEqual([r1, "a", "b"]);
  });

  it("local rooms first, the remote servers part not yet here: no freeze either; freeze once that part arrives", async () => {
    installRooms([room("a", 3), room("b", 30)]);
    const { result, rerender } = renderList({ remote: [], remoteReady: false });
    await waitFor(() => expect(ids(result.current.sidebarRooms.others)).toEqual(["a", "b"]));
    act(() => result.current.freezeRoomList());
    // Not frozen: b with a new message moves to the front
    act(() => result.current.setRooms([room("a", 3), room("b", 0)]));
    expect(ids(result.current.sidebarRooms.others)).toEqual(["b", "a"]);

    rerender({ remote: [guest("r1", 5)], remoteReady: true });
    await waitFor(() =>
      expect(ids(result.current.sidebarRooms.others)).toEqual(["b", "a", "remote:http://x:1#r1"]),
    );
    act(() => result.current.setRooms([room("a", 0), room("b", 30)]));
    expect(ids(result.current.sidebarRooms.others)).toEqual(["b", "a", "remote:http://x:1#r1"]);
  });

  it("the mouse left before the data was complete: no freeze, and it does not suddenly freeze once the data completes", async () => {
    installRooms([room("a", 3), room("b", 30)]);
    const { result, rerender } = renderList({ remote: [], remoteReady: false });
    await waitFor(() => expect(ids(result.current.sidebarRooms.others)).toEqual(["a", "b"]));
    act(() => result.current.freezeRoomList());
    act(() => result.current.thawRoomList(detached()));
    rerender({ remote: [guest("r1", 5)], remoteReady: true });
    await waitFor(() =>
      expect(ids(result.current.sidebarRooms.others)).toEqual(["a", "remote:http://x:1#r1", "b"]),
    );
    act(() => result.current.setRooms([room("a", 3), room("b", 0)]));
    expect(ids(result.current.sidebarRooms.others)).toEqual(["b", "a", "remote:http://x:1#r1"]);
  });

  it("data already complete (the usual mouse-enters-the-list case): freezes at once, later arrivals go last, moving away re-sorts by activity", async () => {
    installRooms([room("a", 3), room("b", 30)]);
    const { result } = renderList({ remote: [guest("r1", 5)], remoteReady: true });
    await waitFor(() =>
      expect(ids(result.current.sidebarRooms.others)).toEqual(["a", "remote:http://x:1#r1", "b"]),
    );
    act(() => result.current.freezeRoomList());
    // b got a new message and c was newly created: the order does not move while frozen, new arrivals go last
    act(() => result.current.setRooms([room("a", 3), room("b", 0), room("c", 0)]));
    expect(ids(result.current.sidebarRooms.others)).toEqual([
      "a",
      "remote:http://x:1#r1",
      "b",
      "c",
    ]);
    act(() => result.current.thawRoomList(detached()));
    expect(ids(result.current.sidebarRooms.others)).toEqual([
      "b",
      "c",
      "a",
      "remote:http://x:1#r1",
    ]);
  });

  it("room fetch failed, the server later pushes rooms: they count as arrived at the moment they are pushed, and freeze if the mouse is still in the list", async () => {
    installRooms(new Response("nope", { status: 500 }));
    const { result } = renderList({ remote: [], remoteReady: true });
    await waitFor(() => expect(setError).toHaveBeenCalled());
    act(() => result.current.freezeRoomList());
    act(() => result.current.setRooms([room("a", 3), room("b", 30)]));
    await waitFor(() => expect(ids(result.current.sidebarRooms.others)).toEqual(["a", "b"]));
    act(() => result.current.setRooms([room("a", 3), room("b", 0)]));
    expect(ids(result.current.sidebarRooms.others)).toEqual(["a", "b"]);
    act(() => result.current.thawRoomList(detached()));
    expect(ids(result.current.sidebarRooms.others)).toEqual(["b", "a"]);
  });
});
