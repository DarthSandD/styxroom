import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { MetaResponse, RoomSummary, RoomsResponse } from "@styxroom/protocol";
import {
  sortRoomsForSidebar,
  orderRooms,
  storedRoomOrderKey,
  useRoomReorder,
} from "./room-reorder";
import { serverError } from "./server-text";
import type { ReadStateApi } from "./read-state";
import { sortRooms } from "./rooms";
import { applyPinOrder, roomGroupOf, sidebarEntries } from "./room-groups";
import { mergeSidebarEntries } from "./sidebar-remote-rooms";
import type { RemoteGuestRoom } from "./remote-servers-model";
import { t } from "./i18n";

/** No rooms from other servers (opened in a browser, or never joined any) */
const NO_REMOTE: readonly RemoteGuestRoom[] = [];

/**
 * The room list: per-room summaries, read positions, sidebar sorting and pinning.
 * @param remote rooms you can enter on other people's servers: merged into the room list, sorting
 * with local rooms by most recent activity (see sidebar-remote-rooms.ts)
 * @param remoteReady whether the other-servers part has arrived; while it has not, the mouse
 * entering the list does not freeze the order — freeze only once both parts are here (see freezeRoomList)
 */
export function useRoomList({
  base,
  authToken,
  meta,
  isOwner,
  username,
  latestSeqRef,
  readState,
  setError,
  remote = NO_REMOTE,
  remoteReady = true,
}: {
  base: string;
  authToken: string | undefined;
  meta: MetaResponse | undefined;
  isOwner: boolean;
  username: string;
  latestSeqRef: RefObject<number>;
  readState: ReadStateApi;
  setError: Dispatch<SetStateAction<string | undefined>>;
  remote?: readonly RemoteGuestRoom[] | undefined;
  remoteReady?: boolean | undefined;
}) {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  /** Local rooms have arrived once (fetched, or the server pushed the whole set after a reconnect; having no rooms at all still counts, an empty list counts as arrived) */
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  /**
   * The setRooms handed to the connection. Only a whole set (a value) counts as arrived; stray events
   * in the connection (room.activity, room.deleted) are functional updates. As soon as the page
   * connects, its own online status brings a room.activity; if that beats the /api/rooms response,
   * the list is still empty, so it cannot count as arrived
   */
  const setRoomsFromServer = useCallback<Dispatch<SetStateAction<RoomSummary[]>>>((value) => {
    setRooms(value);
    if (typeof value !== "function") setRoomsLoaded(true);
  }, []);
  const { readSeqs, advance: advanceReadSeqs, sync: syncReadState } = readState;
  const [showArchivedRooms, setShowArchivedRooms] = useState(false);
  // 房间顺序：置顶的在最前（顺序存在服务端，跟着房主走），其余按最近活跃倒序。
  // 鼠标停在列表上或焦点在列表里时，不置顶区暂停重排，免得正要点的房间被新消息顶走
  // What freezes is the order of the rooms not pinned on their own, one by one (including those inside a group pinned as a whole); a group's position follows its first room, so groups stay put too;
  // Merged-in rooms from other servers (see sidebar-remote-rooms.ts) are recorded in it too, so while the mouse hovers they are not pushed aside by new messages either.
  // On open or refresh the mouse may already be hovering the list while local rooms and other servers have not all arrived: the half that is here must not be recorded as the frozen order
  // (later arrivals would land in a batch at the end, only recovering on mouse-out), so record "wants to freeze" first and freeze once both parts are here; if the mouse leaves before then, do not freeze
  const [roomListFrozen, setRoomListFrozen] = useState<string[]>();
  const [freezeWanted, setFreezeWanted] = useState(false);
  const ready = roomsLoaded && remoteReady;
  const orderedRooms = useMemo(() => {
    const sorted = sortRoomsForSidebar(
      rooms
        .filter((room) => showArchivedRooms || !room.archivedAt)
        // 访客看不到房主的置顶
        .map((room) => {
          if (isOwner || (room.pinned === undefined && room.groupPinned === undefined)) return room;
          const { pinned: _pinned, groupPinned: _groupPinned, ...rest } = room;
          void _pinned;
          void _groupPinned;
          return rest;
        }),
    );
    return roomListFrozen
      ? { pinned: sorted.pinned, others: orderRooms(sorted.others, roomListFrozen) }
      : sorted;
  }, [isOwner, roomListFrozen, rooms, showArchivedRooms]);
  /** The sidebar's items, one by one: rooms, or a group formed from rooms bound to a Feishu group (see sidebarEntries), plus rooms you can enter on other people's servers */
  const sidebarRooms = useMemo(
    () => mergeSidebarEntries(sidebarEntries(orderedRooms), remote, roomListFrozen),
    [orderedRooms, remote, roomListFrozen],
  );
  /** 置顶区里的先后：房间 ID 和整组置顶的组（group:feishu）排在一起，拖动、上移下移都按它 */
  const pinnedIds = useMemo(
    () => sidebarRooms.pinned.map((entry) => entry.id),
    [sidebarRooms.pinned],
  );
  const frozenIds = useCallback(
    () => [
      // The merged items (local rooms, Feishu groups, other people's rooms)
      ...sidebarRooms.others.map((entry) => entry.id),
      // Rooms inside a Feishu group need their order fixed too: the group as a whole is recorded above, so record them again here by room ID (orderRooms recognises room IDs)
      ...orderedRooms.others.filter((room) => roomGroupOf(room)).map((room) => room.id),
    ],
    [orderedRooms.others, sidebarRooms.others],
  );
  const freezeRoomList = () => {
    if (!ready) {
      setFreezeWanted(true);
      return;
    }
    setRoomListFrozen((current) => current ?? frozenIds());
  };
  // When the data completes and the mouse is still in the list (moving away clears the "wants to freeze" via thawRoomList): freeze now
  useEffect(() => {
    if (!freezeWanted || !ready) return;
    setRoomListFrozen((current) => current ?? frozenIds());
    setFreezeWanted(false);
  }, [freezeWanted, frozenIds, ready]);
  const thawRoomList = (element: HTMLElement) => {
    if (element.matches(":hover") || element.contains(document.activeElement)) return;
    setRoomListFrozen(undefined);
    setFreezeWanted(false);
  };
  const refreshRoomsRef = useRef<() => Promise<unknown>>(undefined);
  /**
   * 整份写回置顶列表（房间 ID 和整组置顶的组排在一起）：先在本地改好，服务端确认后会广播新的房间摘要。
   * 组的位置记在组里每个房间的 groupPinned 上，和服务端推来的一样
   */
  const savePinnedRooms = useCallback(
    (next: string[]) => {
      setRooms((current) => applyPinOrder(current, next));
      void fetch(`${base}/api/room-pins`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({ roomIds: next }),
      })
        .then(async (response) => {
          if (!response.ok) {
            const failure: unknown = await response.json().catch(() => ({}));
            throw new Error(
              serverError(failure) ?? t("置顶没保存上（{0}）", { 0: response.status }),
            );
          }
        })
        .catch((reason: unknown) => {
          setError(reason instanceof Error ? reason.message : String(reason));
          // 没存上就以服务端为准重新拉一遍
          void refreshRoomsRef.current?.().catch(() => undefined);
        });
    },
    [authToken, base],
  );
  // 拖动和 Alt+↑/↓ 只在置顶区里排序
  const roomReorder = useRoomReorder(pinnedIds, savePinnedRooms);
  useEffect(() => {
    try {
      localStorage.removeItem(storedRoomOrderKey);
    } catch {
      // 清不掉也无妨：已经不再读取
    }
  }, []);
  const activeRoomCount = useMemo(() => rooms.filter((room) => !room.archivedAt).length, [rooms]);

  /**
   * 正看着的房间读到最新：页面在后台时不算（不然开着没看的那台设备会把别的设备上的未读也清掉），
   * 回到前台时再补记
   */
  const markRoomRead = useCallback(
    (roomId: string) => {
      const seq = latestSeqRef.current;
      if (seq <= 0 || document.visibilityState !== "visible") return;
      advanceReadSeqs({ [roomId]: seq });
    },
    [advanceReadSeqs],
  );

  const upsertRoom = useCallback((room: RoomSummary) => {
    setRooms((current) =>
      sortRooms([...current.filter((existing) => existing.id !== room.id), room]),
    );
  }, []);

  /** 房间被彻底删除：从列表里拿掉（置顶的位置由服务端随后推来的摘要更新） */
  const removeRoom = useCallback((roomId: string) => {
    setRooms((current) => current.filter((room) => room.id !== roomId));
  }, []);

  const refreshRooms = useCallback(async () => {
    if (!meta || !authToken) return;
    const response = await fetch(`${base}/api/rooms?includeArchived=true`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!response.ok) throw new Error(t("房间列表拉取失败 ({0})", { 0: response.status }));
    const payload = (await response.json()) as RoomsResponse;
    setRooms(sortRooms(payload.rooms));
    setRoomsLoaded(true);
    // 已读位置和 Server 对齐（打开页面、重连时）；对不上只影响未读标记，不报错
    void syncReadState(payload.rooms.map((room) => room.id)).catch(() => undefined);
  }, [authToken, base, meta, syncReadState]);
  refreshRoomsRef.current = refreshRooms;

  useEffect(() => {
    if (!meta || !username) return;
    void refreshRooms().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [meta, refreshRooms, username]);

  /** 「标为已读」：房间菜单是一个，分组菜单是组里所有房间 */
  function markRoomReadNow(...targets: RoomSummary[]) {
    advanceReadSeqs(Object.fromEntries(targets.map((room) => [room.id, room.latestSeq])));
  }

  return {
    rooms,
    setRooms: setRoomsFromServer,
    readSeqs,
    showArchivedRooms,
    setShowArchivedRooms,
    sidebarRooms,
    pinnedIds,
    freezeRoomList,
    thawRoomList,
    savePinnedRooms,
    roomReorder,
    activeRoomCount,
    markRoomRead,
    upsertRoom,
    removeRoom,
    refreshRooms,
    markRoomReadNow,
  };
}
