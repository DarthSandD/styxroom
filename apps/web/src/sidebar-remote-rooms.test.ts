import { describe, expect, it } from "vitest";
import type { RoomSummary } from "@styxroom/protocol";
import { sidebarEntries } from "./room-groups";
import { mergeSidebarEntries } from "./sidebar-remote-rooms";
import type { RemoteGuestRoom } from "./remote-servers-model";

const at = (minutesAgo: number) =>
  new Date(Date.parse("2026-12-07T12:00:00Z") - minutesAgo * 60_000);

const local = (id: string, minutesAgo: number, extra: Partial<RoomSummary> = {}): RoomSummary =>
  ({
    id,
    name: id,
    createdAt: at(600).toISOString(),
    lastActivityAt: at(minutesAgo).toISOString(),
    ...extra,
  }) as RoomSummary;

const remote = (origin: string, id: string, minutesAgo?: number): RemoteGuestRoom => ({
  kind: "remote",
  id: `remote:${origin}#${id}`,
  origin,
  host: new URL(origin).host,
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
    ...(minutesAgo === undefined ? {} : { lastActivityAt: at(minutesAgo).toISOString() }),
  },
});

/** Only look at which item each is: local rooms and Feishu groups by ID, other people's rooms as remote:… */
const ids = (entries: readonly { id: string }[]) => entries.map((entry) => entry.id);

describe("mergeSidebarEntries: other people's rooms merged into the room list", () => {
  it("sorts with local rooms by most recent activity: lands before the first older local room; unchanged when there are no remote rooms", () => {
    const rooms = { pinned: [], others: [local("a", 1), local("b", 30), local("c", 90)] };
    expect(ids(mergeSidebarEntries(sidebarEntries(rooms), [], undefined).others)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(
      ids(
        mergeSidebarEntries(
          sidebarEntries(rooms),
          [remote("http://x:1", "r1", 45), remote("http://x:1", "r0", 2)],
          undefined,
        ).others,
      ),
    ).toEqual(["a", "remote:http://x:1#r0", "b", "remote:http://x:1#r1", "c"]);
  });

  it("other side is an old web version that reported no recent-activity time: after local rooms, before archived rooms; ordered among themselves by address and room ID", () => {
    const rooms = {
      pinned: [],
      others: [local("a", 1), local("old", 5, { archivedAt: at(1).toISOString() })],
    };
    expect(
      ids(
        mergeSidebarEntries(
          sidebarEntries(rooms),
          [remote("http://y:1", "r9"), remote("http://x:1", "r1"), remote("http://x:1", "r2", 3)],
          undefined,
        ).others,
      ),
    ).toEqual(["a", "remote:http://x:1#r2", "remote:http://x:1#r1", "remote:http://y:1#r9", "old"]);
  });

  it("equally fresh puts the local room first; a Feishu group counts as one item, at its most active room's position", () => {
    const rooms = {
      pinned: [],
      others: [
        local("fs-a", 10, { imGroups: 1 }),
        local("fs-b", 50, { imGroups: 1 }),
        local("plain", 40),
      ],
    };
    expect(
      ids(
        mergeSidebarEntries(
          sidebarEntries(rooms),
          [
            remote("http://x:1", "r4", 5),
            remote("http://x:1", "r1", 10),
            remote("http://x:1", "r3", 20),
            remote("http://x:1", "r2", 39),
          ],
          undefined,
        ).others,
      ),
    ).toEqual([
      "remote:http://x:1#r4",
      "group:feishu",
      "remote:http://x:1#r1",
      "remote:http://x:1#r3",
      "remote:http://x:1#r2",
      "plain",
    ]);
  });

  it("while the mouse hovers the list, the recorded order holds and remote rooms stay put too; anything arriving after the freeze goes last; the pinned section holds no remote rooms", () => {
    const rooms = {
      pinned: [local("pin", 1, { pinned: 0 })],
      others: [local("a", 1), local("b", 30)],
    };
    const guest = [remote("http://x:1", "r1", 5)];
    const frozen = ["a", "remote:http://x:1#r1", "b"];
    // b just got a new message, and so did r1: the order follows what was recorded
    const roomsLater = {
      pinned: rooms.pinned,
      others: [local("a", 1), local("b", 0)],
    };
    expect(
      ids(
        mergeSidebarEntries(sidebarEntries(roomsLater), [remote("http://x:1", "r1", 0)], frozen)
          .others,
      ),
    ).toEqual(["a", "remote:http://x:1#r1", "b"]);
    // Rooms created and remote rooms newly reported during the freeze go last
    expect(
      ids(
        mergeSidebarEntries(
          sidebarEntries({ pinned: rooms.pinned, others: [local("a", 1), local("new", 0)] }),
          [remote("http://x:1", "r1", 0), remote("http://x:1", "r2", 0)],
          frozen,
        ).others,
      ),
    ).toEqual(["a", "remote:http://x:1#r1", "new", "remote:http://x:1#r2"]);
    expect(mergeSidebarEntries(sidebarEntries(rooms), guest, frozen).pinned).toEqual([
      { kind: "room", id: "pin", room: rooms.pinned[0] },
    ]);
  });
});
