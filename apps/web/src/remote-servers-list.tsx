/**
 * Other people's servers' rooms live in two places in the local sidebar:
 * - ones you have entered yourself (with a guest identity): merged into the "Room list", sorting with
 *   local rooms by most recent activity (see sidebar-remote-rooms.ts); a small tag right of the name
 *   carries the other Styx's name, and unread, someone-@-mentioned-you and awaiting-your-action marks
 *   match the local room rows; tapping opens it on the right of the main window (the sidebar stays
 *   put, this row is marked the current room); the right-click menu (touch: the "..." button, or a
 *   long press) offers "Open in new window" and "Forget this server".
 * - ones where only your agent is (brought in with a join command): stay at the bottom in "Other
 *   people's servers", grouped by server, with the agent's name and whether it is online under the
 *   room name; tapping opens the matching row in Settings -> This computer -> Agents taken elsewhere.
 *   You have no guest identity yourself, so it does not pretend you can enter the room.
 * Groups can be collapsed; a server with a standalone window open carries a small dot; when the
 * other side's page is not open, or open but not yet reported, the last recorded numbers show, with
 * the time marked.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { RemoteJoin } from "@styxroom/protocol";
import { t } from "./i18n";
import { Icon } from "./app-icons";
import { Button, IconButton } from "./button";
import { Tooltip } from "./tooltip";
import { Chevron } from "./select";
import {
  desktopBridge,
  sanitizeRemoteServers,
  type DesktopRemoteApi,
  type DesktopRemoteServer,
} from "./desktop-bridge";
import {
  buildRemoteGroups,
  remoteAgentGroups,
  remoteGuestRooms,
  remoteRoomUrl,
  reportedTimeText,
  type RemoteGuestRoom,
  type RemoteServerGroup,
  type RemoteStaleKind,
} from "./remote-servers-model";
import type { LocalAgentsState } from "./local-agents";
import { storedRemoteGroupsCollapsedKey } from "./app-storage";
import { Pressable } from "./pressable";
import { useLongPress } from "./long-press";

/** 「带到别处的 Agent」清单多久拉一次（和设置里那一块一样） */
const JOINS_POLL_MS = 5_000;
/** 旧数据的时间说明每分钟换一次 */
const CLOCK_TICK_MS = 60_000;

/** 圆点沿用本机 Agent 列表的样式：在线绿、连接中黄、离线灰；文字另写，不只靠颜色 */
const agentDotClass: Record<RemoteJoin["status"], string> = {
  online: "running",
  connecting: "starting",
  stopped: "stopped",
};

function statusText(status: RemoteJoin["status"]): string {
  switch (status) {
    case "online":
      return t("在线");
    case "connecting":
      return t("连接中");
    case "stopped":
      return t("已离线");
  }
}

/** The current time: ticks every minute while stale numbers are shown (so "5 minutes ago" keeps up); no timer when no stale data needs marking */
function useClock(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return now;
}

/** Why the numbers shown are stale: not opened, and opened but the page has not reported (login page, old web version), are two different things */
function staleReason(stale: RemoteStaleKind | undefined): string | undefined {
  switch (stale) {
    case "closed":
      return t("还没打开，显示的是对方页面上次汇报的");
    case "silent":
      return t("已经打开，但对方页面还没汇报房间：可能停在登录页，或是旧版本的网页");
    default:
      return undefined;
  }
}

function readCollapsed(): string[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storedRemoteGroupsCollapsedKey) ?? "[]",
    );
    return Array.isArray(parsed)
      ? (parsed as unknown[]).filter((item) => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

/** 哪些服务器折叠着：存在这台设备上，刷新后保持；默认都展开 */
function useCollapsedRemoteServers() {
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsed);
  const toggle = useCallback((origin: string) => {
    setCollapsed((current) => {
      const next = current.includes(origin)
        ? current.filter((item) => item !== origin)
        : [...current, origin];
      try {
        localStorage.setItem(storedRemoteGroupsCollapsedKey, JSON.stringify(next));
      } catch {
        // 存不上（隐私模式、配额满）只影响刷新后的状态
      }
      return next;
    });
  }, []);
  return { isCollapsed: (origin: string) => collapsed.includes(origin), toggle };
}

/** Someone else's room currently shown on the right of the main window */
export type RemoteShown = { origin: string; roomId?: string };

export type RemoteServersState = {
  /** The desktop's "other people's servers" capability; absent when opened in a browser, or on an old desktop version */
  remote: DesktopRemoteApi | undefined;
  /**
   * Someone else's room is shown on the right of the main window (new desktop version): the sidebar
   * stays local, the right side is the other side's page; nothing means a local room. After a tap, and
   * before the desktop answers, show what was tapped, so it does not flash
   */
  shown: RemoteShown | undefined;
  /** A sidebar tap on someone else's room: placed on the right of the main window (on an old desktop version, or when that server has a standalone window open, switch to that window) */
  openRoom: (entry: RemoteGuestRoom) => void;
  /** Switch the right of the main window back to a local room */
  showLocal: () => void;
  /** Right-click "Open in new window": opens in a standalone window (an old desktop version always uses standalone windows) */
  openWindow: (url: string) => void;
  /**
   * The servers the desktop remembers have been fetched (in a browser there is no desktop, so this is
   * always true). Before they arrive the room list does not freeze its order: if the mouse entered the
   * list before the data was complete, only the half that was there at the time would freeze
   * (see useRoomList's freezeRoomList)
   */
  ready: boolean;
  /** Grouped by server: rooms you can enter (guest, merged into the room list) and rooms where only an agent is (staying at the bottom) */
  groups: RemoteServerGroup[];
  /** Merged into the room list: every room you can enter on any server */
  guest: RemoteGuestRoom[];
};

type LocalAgentsStateLite = Pick<LocalAgentsState, "enabled" | "remoteJoins">;

/**
 * The other people's servers the desktop remembers (rooms the other pages reported) and the
 * "agents taken elsewhere" the local Styx remembers, combined into the two parts the sidebar needs:
 * the rooms you can enter, merged into the room list (for useRoomList), and the agent-only rooms
 * grouped by server at the bottom (for RemoteServerList).
 * Only the desktop's local page has anything here; opened in a browser, both parts are empty
 */
export function useRemoteServers(local: LocalAgentsStateLite | undefined): RemoteServersState {
  const remote = desktopBridge()?.remote;
  const [servers, setServers] = useState<DesktopRemoteServer[]>([]);
  const [joins, setJoins] = useState<RemoteJoin[]>();
  const [listed, setListed] = useState(false);

  useEffect(() => {
    if (!remote) return;
    let alive = true;
    void remote.list().then(
      (list) => {
        if (!alive) return;
        setServers(sanitizeRemoteServers(list));
        setListed(true);
      },
      // If it cannot be fetched, do not wait forever: treat it as arrived and list as usual
      () => alive && setListed(true),
    );
    const off = remote.onChange((list) => setServers(sanitizeRemoteServers(list)));
    return () => {
      alive = false;
      off();
    };
  }, [remote]);

  const fetchJoins = local?.enabled ? local.remoteJoins : undefined;
  useEffect(() => {
    if (!fetchJoins) return;
    let alive = true;
    const refresh = () =>
      fetchJoins().then(
        (list) => alive && setJoins(list),
        (reason: unknown) => {
          // 旧版 Server 没有这个接口：这一块不显示
          if ((reason as { status?: number }).status === 404 && alive) setJoins([]);
        },
      );
    void refresh();
    const timer = window.setInterval(() => void refresh(), JOINS_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [fetchJoins]);

  const groups = useMemo(() => buildRemoteGroups(servers, joins), [servers, joins]);
  const guest = useMemo(() => remoteGuestRooms(groups), [groups]);

  // Tell the desktop this page can put other people's rooms on the right: from then on "join
  // someone else's room", menus and links all stay in the main window, with no more standalone
  // windows (an old web page does not say this, so the desktop keeps opening windows)
  useEffect(() => {
    remote?.frame?.(null);
  }, [remote]);

  /** Show what was tapped while the desktop has not answered yet (null means a local room was tapped); undefined means not waiting, follow what the desktop says */
  const [optimistic, setOptimistic] = useState<RemoteShown | null>();
  const pending = useRef(0);
  const fromDesktop = useMemo(() => {
    const server = servers.find((item) => item.shown);
    if (!server) return undefined;
    // When the other page's URL has no room (sitting on the login page), use the current room it reported
    const roomId = server.shownRoom ?? server.rooms?.find((room) => room.current)?.id;
    return { origin: server.origin, ...(roomId ? { roomId } : {}) };
  }, [servers]);
  const shown = optimistic === undefined ? fromDesktop : (optimistic ?? undefined);
  const request = useCallback(
    (target: RemoteShown | null) => {
      if (!remote?.show) return;
      pending.current += 1;
      setOptimistic(target);
      void remote
        .show(target)
        .catch(() => undefined)
        .finally(() => {
          pending.current -= 1;
          if (pending.current === 0) setOptimistic(undefined);
        });
    },
    [remote],
  );
  const openRoom = useCallback(
    (entry: RemoteGuestRoom) => {
      const url = remoteRoomUrl(entry.origin, entry.room.id);
      if (!remote) return;
      if (!remote.show) {
        void remote.open(url);
        return;
      }
      // A standalone window is open: the desktop switches to that window and the right of the main window stays put
      if (servers.find((server) => server.origin === entry.origin)?.window) {
        void remote.show({ origin: entry.origin, roomId: entry.room.id });
        return;
      }
      request({ origin: entry.origin, roomId: entry.room.id });
    },
    [remote, request, servers],
  );
  const showLocal = useCallback(() => {
    if (shown) request(null);
  }, [request, shown]);
  const openWindow = useCallback(
    (url: string) => {
      if (!remote) return;
      void (remote.openWindow ? remote.openWindow(url) : remote.open(url));
    },
    [remote],
  );
  return {
    remote,
    ready: !remote || listed,
    groups,
    guest,
    shown,
    openRoom,
    showLocal,
    openWindow,
  };
}

export type RemoteServerListProps = {
  state: RemoteServersState;
  /** Tapped a room where only an agent is: open Settings -> This computer -> Agents taken elsewhere, positioned at that row */
  openRemoteJoins?: ((joinId: string) => void) | undefined;
};

/** "Other people's servers" at the bottom: rooms where only your agent is, grouped by server; rooms you can enter are all merged into the room list, and servers with none are not listed */
export function RemoteServerList({ state, openRemoteJoins }: RemoteServerListProps) {
  const groups = remoteAgentGroups(state.groups);
  const collapsed = useCollapsedRemoteServers();
  const now = useClock(groups.some((group) => group.stale !== undefined));
  if (!state.remote || groups.length === 0) return null;
  return (
    <div className="remote-servers" role="group" aria-label={t("别人的服务器")}>
      <div className="remote-servers-title">{t("别人的服务器")}</div>
      {groups.map((group) => (
        <RemoteServerSection
          key={group.origin}
          group={group}
          now={now}
          collapsed={collapsed.isCollapsed(group.origin)}
          onToggle={() => collapsed.toggle(group.origin)}
          forget={group.known ? () => void state.remote?.remove(group.origin) : undefined}
          openRemoteJoins={openRemoteJoins}
        />
      ))}
    </div>
  );
}

function RemoteServerSection({
  group,
  now,
  collapsed,
  onToggle,
  forget,
  openRemoteJoins,
}: {
  group: RemoteServerGroup;
  now: number;
  collapsed: boolean;
  onToggle: () => void;
  /** 桌面端记着的服务器才能忘掉；只有 Agent 在的不在桌面端的列表里 */
  forget: (() => void) | undefined;
  openRemoteJoins: RemoteServerListProps["openRemoteJoins"];
}) {
  const listId = useId();
  const [confirm, setConfirm] = useState(false);
  const removeRef = useRef<HTMLButtonElement>(null);
  const wasConfirm = useRef(false);
  // After "Cancel", focus returns to the forget button (do not steal focus on first mount; when the whole group is gone after forgetting, do nothing)
  useEffect(() => {
    if (confirm) {
      wasConfirm.current = true;
      return;
    }
    if (!wasConfirm.current) return;
    wasConfirm.current = false;
    removeRef.current?.focus({ preventScroll: true });
  }, [confirm]);
  const staleText = group.stale ? reportedTimeText(group.reportedAt, now) : undefined;
  const staleTitle = staleReason(group.stale);
  const name = t("{0}，{1} 个房间只有你的 Agent 在", { 0: group.name, 1: group.agents.length });
  const openDot = group.window ? (
    <span className="remote-server-open-dot" role="img" aria-label={t("窗口已打开")} />
  ) : undefined;
  return (
    <div
      className={`remote-server-group ${collapsed ? "collapsed" : ""}`}
      role="group"
      aria-label={group.name}
      data-origin={group.origin}
    >
      <div className="remote-server-head">
        <Pressable
          className="remote-server-toggle"
          aria-expanded={!collapsed}
          aria-controls={listId}
          aria-label={name}
          onClick={onToggle}
        >
          <span className="room-group-chevron" aria-hidden="true">
            <Chevron />
          </span>
          <span className="remote-server-title" aria-hidden="true">
            <Icon name="external" size={12} />
            <Tooltip content={group.name === group.host ? undefined : group.host}>
              <span className="remote-server-name">{group.name}</span>
            </Tooltip>
            {openDot}
            {staleText && staleTitle ? (
              <Tooltip content={staleTitle}>
                <span className="remote-server-stale">
                  <Icon name="clock" size={11} />
                  {staleText}
                </span>
              </Tooltip>
            ) : (
              <span className="panel-meta">{group.agents.length}</span>
            )}
          </span>
        </Pressable>
        {forget &&
          (confirm ? (
            <span className="remote-server-confirm">
              <Button size="sm" onClick={() => setConfirm(false)}>
                {t("取消")}
              </Button>
              <Button size="sm" variant="danger" onClick={forget}>
                {t("忘掉")}
              </Button>
            </span>
          ) : (
            <IconButton
              ref={removeRef}
              className="remote-server-remove"
              label={t("忘掉 {0}（关掉窗口，清掉在那里的访客身份）", { 0: group.host })}
              onClick={() => setConfirm(true)}
            >
              <Icon name="close" size={13} />
            </IconButton>
          ))}
      </div>
      <div id={listId} className="remote-server-rooms">
        {collapsed
          ? null
          : group.agents.map((row) => (
              <RemoteAgentRoomRow
                key={row.key}
                row={row}
                onOpen={openRemoteJoins ? () => openRemoteJoins(row.agents[0]!.id) : undefined}
              />
            ))}
      </div>
    </div>
  );
}

/**
 * Someone else's room in the room list: the same marks as a local room row, with a small tag right
 * of the name carrying the other Styx's name (when the other page is not open, or the page has not
 * reported, the tag carries a small clock: the numbers shown are the last recorded ones; when the
 * other side has a standalone window open with this room in it, a small dot).
 * Tapping opens it on the right of the main window (the sidebar stays put), and this row is then
 * marked the current room just like a local room; on an old desktop version, or when that server has
 * a standalone window open, switch to that window to open it
 */
export function RemoteRoomRow({
  entry,
  active = false,
  inWindow = false,
  onOpen,
  onMenu,
}: {
  entry: RemoteGuestRoom;
  /** This room is currently shown on the right of the main window */
  active?: boolean;
  /** Tapping opens it in a standalone window (old desktop version, or a standalone window is open) */
  inWindow?: boolean;
  onOpen: (entry: RemoteGuestRoom) => void;
  /** The menu opened by right-click, the touch "..." button and long press (drawn by App: open in new window, forget this server) */
  onMenu:
    | ((event: ReactMouseEvent<HTMLElement>, entry: RemoteGuestRoom, anchor?: HTMLElement) => void)
    | undefined;
}) {
  const longPress = useLongPress();
  const now = useClock(entry.stale !== undefined);
  const { room } = entry;
  const marks = [
    room.attention ? t("{0} 个任务需要处理", { 0: room.attention }) : undefined,
    room.mention ? t("有人 @ 你") : undefined,
    room.unread ? t("有未读消息") : undefined,
    room.running ? t("{0} 个任务进行中", { 0: room.running }) : undefined,
  ].filter((part): part is string => Boolean(part));
  const open = inWindow
    ? t("在单独的窗口里打开 # {0}", { 0: room.name })
    : t("打开 # {0}", { 0: room.name });
  const reason = staleReason(entry.stale);
  // The tag's hover tip: whose Styx it is on; when the numbers shown are stale, say why and from when
  const tag = [
    entry.serverName === entry.host
      ? entry.host
      : t("{0}（{1}）", { 0: entry.serverName, 1: entry.host }),
    ...(reason ? [reason, reportedTimeText(entry.reportedAt, now)] : []),
  ].join(t("，"));
  const showing = Boolean(entry.window && room.current);
  return (
    <div
      className={`room-item remote-room ${active ? "active" : ""}`}
      data-origin={entry.origin}
      data-room={room.id}
      {...longPress}
      onContextMenu={(event) => onMenu?.(event, entry)}
    >
      <Tooltip content={marks.length ? [open, ...marks].join(t("，")) : open}>
        <Pressable
          className="room-item-main"
          aria-current={active}
          aria-label={[
            `# ${room.name}`,
            entry.serverName,
            ...(showing ? [t("窗口已打开")] : []),
            ...marks,
          ].join(t("，"))}
          onClick={() => onOpen(entry)}
        >
          <span className="room-item-label">
            <span className="room-item-title">
              <span className="room-item-name"># {room.name}</span>
              <Tooltip content={tag}>
                <span
                  className="room-item-remote"
                  role="img"
                  aria-label={tag}
                  {...(entry.stale ? { "data-stale": entry.stale } : {})}
                >
                  <Icon name="external" size={12} />
                  <span className="room-item-remote-name" aria-hidden="true">
                    {entry.serverName}
                  </span>
                  {showing && <span className="remote-server-open-dot" aria-hidden="true" />}
                  {reason && <Icon name="clock" size={11} />}
                </span>
              </Tooltip>
            </span>
            {entry.agents && entry.agents.length > 0 && <AgentLine agents={entry.agents} />}
          </span>
          {room.running > 0 && (
            <span className="room-task running" aria-hidden="true">
              <span className="room-task-spinner" />
              {room.running > 1 && room.running}
            </span>
          )}
          {room.attention > 0 && (
            <span className="room-task attention" aria-hidden="true">
              {room.attention > 99 ? "99+" : room.attention}
            </span>
          )}
          {room.mention && <span className="room-task mention">@</span>}
          {room.unread && <span className="room-unread" aria-hidden="true" />}
        </Pressable>
      </Tooltip>
      {/* Touch has no right-click: like the local room rows, a "..." button opens the same menu */}
      {onMenu && (
        <IconButton
          className="room-item-more"
          label={t("{0} 房间的更多操作", { 0: room.name })}
          tooltip={false}
          aria-haspopup="menu"
          onClick={(event) => onMenu(event, entry, event.currentTarget)}
        >
          <Icon name="more" size={16} />
        </IconButton>
      )}
    </div>
  );
}

/** 房间名下面的一行：哪个 Agent 在这个房间里、在不在线（在线绿、连接中黄、离线灰，旁边写状态） */
function AgentLine({ agents }: { agents: readonly RemoteJoin[] }) {
  return (
    <span className="remote-agents">
      {agents.map((join) => (
        <span key={join.id} className={`remote-agent local-agent ${agentDotClass[join.status]}`}>
          <span className="local-agent-dot" aria-hidden="true" />
          <span className="remote-agent-name">{join.name}</span>
          <span className="remote-agent-status">{statusText(join.status)}</span>
        </span>
      ))}
    </span>
  );
}

/** 只有你的 Agent 在的房间：房间名下面一行写哪个 Agent、在不在线；点一下打开设置里那一行 */
function RemoteAgentRoomRow({
  row,
  onOpen,
}: {
  row: RemoteServerGroup["agents"][number];
  onOpen: (() => void) | undefined;
}) {
  const title = row.roomId ? `# ${row.roomId}` : t("所有房间");
  const agents = row.agents
    .map((join) => `${join.name} · ${statusText(join.status)}`)
    .join(t("、"));
  return (
    <Tooltip
      content={t("只有你的 Agent 在这个房间里：{0}。点开到设置里看它、让它离线", { 0: agents })}
    >
      <div className="room-item remote-agent-room" data-room={row.roomId ?? "*"}>
        <Pressable
          className="room-item-main"
          aria-label={[title, agents, t("打开设置")].join(t("，"))}
          aria-haspopup="dialog"
          onClick={onOpen}
        >
          <span className="room-item-label">
            <span className="room-item-title">
              <span className="room-item-name">{title}</span>
            </span>
            <AgentLine agents={row.agents} />
          </span>
        </Pressable>
      </div>
    </Tooltip>
  );
}
