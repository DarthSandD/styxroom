/**
 * Other people's rooms in the local sidebar: the servers the desktop remembers (rooms you have
 * visited, with a guest identity) plus the "agents taken elsewhere" the local Styx remembers (rooms
 * where only your agent is), grouped by server. Pure functions, shared by components and tests.
 *
 * These rooms live in two places in the sidebar:
 * - ones you have entered yourself (with a guest identity) merge into the "Room list" and sort with
 *   local rooms by most recent activity (see sidebar-remote-rooms.ts), with a small tag right of the
 *   name carrying the other Styx's name; the group only keeps its data (guest) and does not show it.
 * - ones where only your agent is (brought in with a join command) stay at the bottom in "Other
 *   people's servers", grouped by server, one room per row in the group.
 */
import type { RemoteJoin } from "@styxroom/protocol";
import type { DesktopRemoteRoom, DesktopRemoteServer } from "./desktop-bridge";
import { getLocale, t } from "./i18n";

/**
 * Two cases where the numbers shown are stale: the other side's page is not open (no standalone
 * window, and not placed in the main window either); or it is open but has not reported rooms since
 * this page load (still refreshing, sitting on the login page, an old web version). A quiet other
 * page never counts as stale by itself — unchanged rooms need no fresh report
 */
export type RemoteStaleKind = "closed" | "silent";

/** A room on someone else's server that you can enter: one item in the room list (see sidebar-remote-rooms.ts) */
export type RemoteGuestRoom = {
  kind: "remote";
  /** remote:<origin>#<roomId>; local room IDs have no colon, so they never collide */
  id: string;
  origin: string;
  host: string;
  /** What the tag says: the other Styx's name, or its address when it has none */
  serverName: string;
  /** The other side's page is open right now (a standalone window, or placed on the right of the main window) */
  open: boolean;
  /** A standalone window is open */
  window: boolean;
  reportedAt: string | undefined;
  /** The numbers shown are stale (see RemoteStaleKind); not stale once the other window is open and has reported since this load */
  stale: RemoteStaleKind | undefined;
  room: DesktopRemoteRoom;
  /** Your agent is also in this room: written under the room name (since you can enter it, no separate agent-only row) */
  agents?: readonly RemoteJoin[];
};

/** A room where only your agent is (you have no guest identity yourself): stays at the bottom; tapping it opens the matching row in settings */
export type RemoteAgentRoom = {
  key: string;
  roomId: string | null;
  agents: readonly RemoteJoin[];
};

export type RemoteServerGroup = {
  origin: string;
  host: string;
  /** The name on the group header: the other Styx's name, or its address when it has none */
  name: string;
  /** The desktop remembers this server (a window was opened): the group header can be forgotten; a server with only agents does not count */
  known: boolean;
  /** The other side's page is open right now (a standalone window, or placed on the right of the main window) */
  open: boolean;
  /** A standalone window is open: the group header carries a small dot */
  window: boolean;
  reportedAt: string | undefined;
  /** The numbers shown are stale (see RemoteStaleKind); not stale once the other window is open and has reported since this load */
  stale: RemoteStaleKind | undefined;
  /** Rooms you can enter: merged into the room list, not shown in this group */
  guest: RemoteGuestRoom[];
  /** Rooms where only your agent is: one row each in this group */
  agents: RemoteAgentRoom[];
};

/** 接入命令里的服务器地址 → 规范的 origin；不是 http(s) 的不要 */
export function remoteJoinOrigin(server: string): string | undefined {
  try {
    const url = new URL(server);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** 点房间时让桌面端打开的地址：对方的网页按 # 房间 id 进房间 */
export function remoteRoomUrl(origin: string, roomId: string): string {
  return `${origin}/#${roomId}`;
}

/** This item's ID in the room list (the frozen order recognises it while the mouse hovers the list) */
export function remoteGuestRoomId(origin: string, roomId: string): string {
  return `remote:${origin}#${roomId}`;
}

export function buildRemoteGroups(
  servers: readonly DesktopRemoteServer[],
  joins: readonly RemoteJoin[] | undefined,
): RemoteServerGroup[] {
  /** Servers that only took an agent in are grouped by origin */
  const agentsByServer = new Map<string, RemoteJoin[]>();
  for (const join of joins ?? []) {
    const origin = remoteJoinOrigin(join.server);
    if (!origin) continue;
    const list = agentsByServer.get(origin);
    if (list) list.push(join);
    else agentsByServer.set(origin, [join]);
  }

  /** The rooms on this server where your agent is, one row each (sorted by room ID; agents within a row sorted by name) */
  const agentRooms = (origin: string): RemoteAgentRoom[] => {
    const byRoom = new Map<string, RemoteJoin[]>();
    for (const join of agentsByServer.get(origin) ?? []) {
      const key = join.roomId ?? "";
      const list = byRoom.get(key);
      if (list) list.push(join);
      else byRoom.set(key, [join]);
    }
    return [...byRoom]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([roomId, agents]) => ({
        key: `${origin}#${roomId}`,
        roomId: roomId || null,
        agents: [...agents].sort((a, b) => a.name.localeCompare(b.name)),
      }));
  };

  const groups: RemoteServerGroup[] = servers.map((server) => {
    const agents = agentRooms(server.origin);
    // Your agent is also in a room you have visited: merge it onto that row; only what is left counts as "only the agent is there"
    const guest: RemoteGuestRoom[] = (server.rooms ?? []).map((room) => {
      const inRoom = agents.find((row) => row.roomId === room.id);
      return {
        kind: "remote",
        id: remoteGuestRoomId(server.origin, room.id),
        origin: server.origin,
        host: server.host,
        serverName: displayName(server.name, server.host),
        open: server.open,
        window: server.window === true,
        reportedAt: server.reportedAt,
        stale: staleKind(server.open, server.reportedAt),
        room,
        ...(inRoom ? { agents: inRoom.agents } : {}),
      };
    });
    return {
      origin: server.origin,
      host: server.host,
      name: displayName(server.name, server.host),
      known: true,
      open: server.open,
      window: server.window === true,
      reportedAt: server.reportedAt,
      stale: staleKind(server.open, server.reportedAt),
      guest,
      agents: agents.filter((row) => !(server.rooms ?? []).some((room) => room.id === row.roomId)),
    };
  });
  const listed = new Set(servers.map((server) => server.origin));
  const agentOnly = [...agentsByServer]
    .filter(([origin]) => !listed.has(origin))
    .sort(([, a], [, b]) => (b[0]?.startedAt ?? "").localeCompare(a[0]?.startedAt ?? ""))
    .map(([origin]) => {
      const rooms = agentRooms(origin);
      return {
        origin,
        host: hostOf(origin),
        name: hostOf(origin),
        known: false,
        open: false,
        window: false,
        reportedAt: undefined,
        stale: undefined,
        guest: [],
        agents: rooms,
      };
    });
  return [...groups, ...agentOnly];
}

/** Merged into the room list: every room you can enter on any server, in the order the servers remember, then the order the rooms remember */
export function remoteGuestRooms(groups: readonly RemoteServerGroup[]): RemoteGuestRoom[] {
  return groups.flatMap((group) => group.guest);
}

/** What is left in the groups at the bottom: rooms where only your agent is (rooms you can enter are all merged into the room list; servers with none are not listed) */
export function remoteAgentGroups(groups: readonly RemoteServerGroup[]): RemoteServerGroup[] {
  return groups.filter((group) => group.agents.length > 0);
}

/** The group header's name: the other Styx's name; ones never named are all called StyxRoom (the default name), and when several of those together cannot be told apart, the address is written instead */
function displayName(name: string | undefined, host: string): string {
  return name && name !== "StyxRoom" ? name : host;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** closed when the other side's page is not open (no window, and not placed in the main window); silent when it is open but the desktop says it has not reported since this page load; otherwise not stale */
function staleKind(open: boolean, reportedAt: string | undefined): RemoteStaleKind | undefined {
  if (!open) return "closed";
  return reportedAt ? undefined : "silent";
}

/**
 * The stale-data note, following a small clock: "just now", "5 minutes ago", "14:05", "yesterday 14:05",
 * "11/25". Kept short because the row also carries the server name; times follow the UI language
 */
export function reportedTimeText(reportedAt: string | undefined, now: number): string {
  if (!reportedAt) return t("没汇报过");
  const at = Date.parse(reportedAt);
  if (Number.isNaN(at)) return t("没汇报过");
  const diff = Math.max(0, now - at);
  if (diff < 60_000) return t("刚刚");
  if (diff < 3_600_000) return t("{0} 分钟前", { 0: Math.floor(diff / 60_000) });
  const date = new Date(at);
  const time = date.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" });
  const day = new Date(now);
  const sameDay = (value: Date) => value.toDateString() === day.toDateString();
  if (sameDay(date)) return time;
  day.setDate(day.getDate() - 1);
  if (sameDay(date)) return t("昨天 {0}", { 0: time });
  return date.toLocaleDateString(getLocale(), { month: "numeric", day: "numeric" });
}
