/**
 * One row per item in the room list: this machine's rooms and Feishu groups (room-groups'
 * sidebarEntries), plus the rooms you can enter on other people's servers (remote-servers-model's
 * RemoteGuestRoom). Other people's rooms sort together with local rooms by most recent activity,
 * newest first; when the other side is an old web version that did not report a recent-activity
 * time, those rooms sort after local rooms and before archived rooms.
 * While the mouse hovers the list the order freezes (use-room-list's roomListFrozen): the frozen
 * order is the merged order, and other people's rooms stay put too.
 */
import type { SidebarEntry } from "./room-groups";
import { orderRooms, roomActivity } from "./room-reorder";
import type { RemoteGuestRoom } from "./remote-servers-model";

export type SidebarListEntry<T> = SidebarEntry<T> | RemoteGuestRoom;

type Activity = { archivedAt?: string; lastActivityAt?: string; createdAt: string };

/** The two sort inputs: archived goes last; the rest sort by most recent activity, newest first. A remote room that reported no activity time counts as the oldest */
function activityOf(entry: SidebarListEntry<Activity>): { archived: boolean; at: number } {
  switch (entry.kind) {
    case "remote": {
      const at = Date.parse(entry.room.lastActivityAt ?? "");
      return { archived: false, at: Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY };
    }
    case "group":
      // A group sorts at the position of its most active room (the same rule sidebarEntries uses to place groups)
      return {
        archived: entry.rooms.every((room) => room.archivedAt),
        at: entry.rooms.reduce(
          (max, room) => Math.max(max, roomActivity(room)),
          Number.NEGATIVE_INFINITY,
        ),
      };
    default:
      return { archived: Boolean(entry.room.archivedAt), at: roomActivity(entry.room) };
  }
}

/** a sorts before b: unarchived before archived; when neither is archived, most recently active first. Equally fresh does not count, so the local one goes first */
function before(
  a: { archived: boolean; at: number },
  b: { archived: boolean; at: number },
): boolean {
  if (a.archived !== b.archived) return b.archived;
  return a.at > b.at;
}

/**
 * Merge other people's rooms into the local rows. Unfrozen: the local order does not move; remote
 * rooms are sorted by activity and inserted one by one, each landing before the first local item
 * it should precede. Frozen: the whole list follows the recorded order, and anything that arrived
 * after the freeze (a new room, a newly reported remote room) goes last.
 * Remote rooms never go in the pinned section.
 */
export function mergeSidebarEntries<T extends Activity>(
  local: { pinned: SidebarEntry<T>[]; others: SidebarEntry<T>[] },
  remote: readonly RemoteGuestRoom[],
  frozen: readonly string[] | undefined,
): { pinned: SidebarEntry<T>[]; others: SidebarListEntry<T>[] } {
  if (frozen)
    return { pinned: local.pinned, others: orderRooms([...local.others, ...remote], frozen) };
  const others: SidebarListEntry<T>[] = [...local.others];
  const sorted = [...remote].sort(
    (a, b) => activityOf(b).at - activityOf(a).at || a.id.localeCompare(b.id),
  );
  for (const entry of sorted) {
    const me = activityOf(entry);
    let index = others.length;
    for (let at = 0; at < others.length; at++) {
      if (before(me, activityOf(others[at]!))) {
        index = at;
        break;
      }
    }
    others.splice(index, 0, entry);
  }
  return { pinned: local.pinned, others };
}
