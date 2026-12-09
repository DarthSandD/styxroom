// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteJoin } from "@styxroom/protocol";
import {
  RemoteRoomRow,
  RemoteServerList,
  useRemoteServers,
  type RemoteServersState,
} from "./remote-servers-list";
import type { RemoteGuestRoom } from "./remote-servers-model";
import type { DesktopRemoteApi, DesktopRemoteRoom, DesktopRemoteServer } from "./desktop-bridge";
import { storedRemoteGroupsCollapsedKey } from "./app-storage";
import type { LocalAgentsState } from "./local-agents";
import { hoverTooltip } from "./test-hover";

const terminal = {
  create: async () => ({ id: "t", shell: "zsh", cwd: "/" }),
  write: () => undefined,
  resize: () => undefined,
  kill: () => undefined,
  onData: () => () => undefined,
  onExit: () => () => undefined,
  onNewRequest: () => () => undefined,
};

const room = (id: string, extra: Partial<DesktopRemoteRoom> = {}) => ({
  id,
  name: `房间 ${id}`,
  unread: false,
  mention: false,
  attention: 0,
  running: 0,
  current: false,
  ...extra,
});

const servers: DesktopRemoteServer[] = [
  {
    origin: "http://10.0.0.2:8787",
    host: "10.0.0.2:8787",
    url: "http://10.0.0.2:8787/#kx001",
    lastOpenedAt: "2026-12-04T09:00:00Z",
    open: true,
    name: "小明的 Styx",
    reportedAt: new Date(Date.now() - 5_000).toISOString(),
    rooms: [
      room("kx001", { name: "设计评审", unread: true, mention: true, attention: 2, running: 1 }),
      room("general", { current: true }),
    ],
  },
  {
    origin: "http://10.0.0.3:8787",
    host: "10.0.0.3:8787",
    url: "http://10.0.0.3:8787/#design",
    lastOpenedAt: "2026-12-04T08:00:00Z",
    open: false,
    reportedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    rooms: [room("design", { name: "设计" })],
  },
];

function join(
  id: string,
  server: string,
  roomId: string | null,
  name: string,
  status: RemoteJoin["status"],
): RemoteJoin {
  return {
    id,
    server,
    roomId,
    name,
    runtime: "claude",
    access: "read-only",
    cwd: null,
    model: null,
    pid: 100,
    background: true,
    status,
    rooms: [],
    startedAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    stoppedAt: null,
    logFile: null,
    canRestart: true,
    lastError: null,
  };
}

const joins: RemoteJoin[] = [
  join("join-1", "http://10.0.0.2:8787", "kx002", "guest-bot", "online"),
  join("join-2", "http://10.0.0.2:8787", "kx002", "review-bot", "stopped"),
  join("join-3", "http://10.0.0.9:8787", "ops", "ops-bot", "connecting"),
  join("join-4", "http://10.0.0.3:8787", "design", "design-bot", "online"),
];

function installBridge(list: unknown = servers, extra: Partial<DesktopRemoteApi> = {}) {
  let listener: ((next: unknown) => void) | undefined;
  const remote: DesktopRemoteApi = {
    ...extra,
    list: vi.fn(async () => list as DesktopRemoteServer[]),
    open: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    onChange: vi.fn((next) => {
      listener = next as (next: unknown) => void;
      return () => {
        listener = undefined;
      };
    }),
    onJoinRequest: () => () => undefined,
  };
  window.styxroomDesktop = { version: 1, platform: "darwin", terminal, remote };
  return { remote, push: (next: unknown) => act(() => listener?.(next)) };
}

function installLocal(list: RemoteJoin[] | Error = joins) {
  const remoteJoins = vi.fn(async () => {
    if (list instanceof Error) throw list;
    return list;
  });
  const local = { enabled: true, remoteJoins } as unknown as Pick<
    LocalAgentsState,
    "enabled" | "remoteJoins"
  >;
  return { local, remoteJoins };
}

type Menu = (
  event: ReactMouseEvent<HTMLElement>,
  entry: RemoteGuestRoom,
  anchor?: HTMLElement,
) => void;

/** Like the room list: the merged-in rooms drawn row by row, with "Other people's servers" below */
function Harness({
  local,
  openRemoteJoins,
  openRemoteRoomMenu,
  onState,
}: {
  local: Pick<LocalAgentsState, "enabled" | "remoteJoins"> | undefined;
  openRemoteJoins?: (joinId: string) => void;
  openRemoteRoomMenu?: Menu;
  /** Each render hands out the hook's result (to watch when ready changes) */
  onState?: (state: RemoteServersState) => void;
}) {
  const state = useRemoteServers(local);
  onState?.(state);
  return (
    <>
      <div className="room-list">
        {state.guest.map((entry) => (
          <RemoteRoomRow
            key={entry.id}
            entry={entry}
            active={state.shown?.origin === entry.origin && state.shown.roomId === entry.room.id}
            inWindow={!state.remote?.show || entry.window}
            onOpen={(target) => state.openRoom(target)}
            onMenu={openRemoteRoomMenu}
          />
        ))}
      </div>
      <RemoteServerList state={state} openRemoteJoins={openRemoteJoins} />
    </>
  );
}

const row = (name: RegExp) =>
  screen.getByRole("button", { name }).closest<HTMLElement>(".room-item")!;

afterEach(() => {
  cleanup();
  delete window.styxroomDesktop;
  localStorage.clear();
});

describe("other people's rooms merged into the room list", () => {
  it("rooms you have visited: the tag right of the name carries the other Styx's name; unread, @-mentioned-you and awaiting-your-action marks match the local room rows; agent-only rooms stay at the bottom", async () => {
    installBridge();
    const { local } = installLocal();
    render(<Harness local={local} />);
    const group = await screen.findByRole("group", { name: "别人的服务器" });
    // At the bottom only servers that still have agent-only rooms remain: all of 10.0.0.3's rooms are enterable, so it is no longer listed
    const sections = within(group).getAllByRole("group");
    expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual([
      "小明的 Styx",
      "10.0.0.9:8787",
    ]);

    const design = row(/^# 设计评审/);
    expect(design.getAttribute("data-origin")).toBe("http://10.0.0.2:8787");
    expect(design.getAttribute("data-room")).toBe("kx001");
    expect(design.className).toContain("remote-room");
    expect(
      within(design)
        .getByRole("button", { name: /^# 设计评审/ })
        .getAttribute("aria-label"),
    ).toBe("# 设计评审，小明的 Styx，2 个任务需要处理，有人 @ 你，有未读消息，1 个任务进行中");
    expect(design.querySelector(".room-task.attention")?.textContent).toBe("2");
    expect(design.querySelector(".room-task.mention")?.textContent).toBe("@");
    expect(design.querySelector(".room-task.running")).not.toBeNull();
    expect(design.querySelector(".room-unread")).not.toBeNull();
    // The tag: an icon plus the other Styx's name; hovering states the address
    const tag = design.querySelector<HTMLElement>(".room-item-remote")!;
    expect(tag.textContent).toBe("小明的 Styx");
    expect(tag.getAttribute("aria-label")).toBe("小明的 Styx（10.0.0.2:8787）");
    expect(tag.hasAttribute("data-stale")).toBe(false);
    expect(tag.querySelectorAll("svg")).toHaveLength(1);
    // The room currently open in the other window: the tag carries a small dot, not drawn as the local "current room" (only one stays lit)
    const current = row(/^# 房间 general/);
    expect(current.classList.contains("active")).toBe(false);
    expect(current.querySelector(".remote-server-open-dot")).not.toBeNull();
    expect(design.querySelector(".remote-server-open-dot")).toBeNull();
    expect(
      within(current)
        .getByRole("button", { name: /^# 房间 general/ })
        .getAttribute("aria-label"),
    ).toBe("# 房间 general，小明的 Styx，窗口已打开");
    // A server with no window open: the tag carries a small clock, hovering says from when the numbers are; no "window open" dot
    const closed = row(/^# 设计，10\.0\.0\.3:8787$/);
    expect(closed.querySelector(".remote-server-open-dot")).toBeNull();
    const closedTag = closed.querySelector<HTMLElement>(".room-item-remote")!;
    expect(closedTag.textContent).toBe("10.0.0.3:8787");
    expect(closedTag.getAttribute("data-stale")).toBe("closed");
    expect(closedTag.querySelectorAll("svg")).toHaveLength(2);
    expect(closedTag.getAttribute("aria-label")).toBe(
      "10.0.0.3:8787，还没打开，显示的是对方页面上次汇报的，5 分钟前",
    );
    expect(await hoverTooltip(closed.querySelector(".room-item-main") ?? closed)).toBe(
      "在单独的窗口里打开 # 设计",
    );
    // Your agent is also in a room you can enter: written under the room name
    expect([...closed.querySelectorAll(".remote-agent")].map((item) => item.textContent)).toEqual([
      "design-bot在线",
    ]);
    expect(design.querySelector(".remote-agents")).toBeNull();

    // The group header at the bottom: the server name and the count of agent-only rooms; a small dot when a window is open
    const [first, agentOnly] = sections;
    expect(within(first!).getByText("小明的 Styx").textContent).toBe("小明的 Styx");
    expect(within(first!).getByLabelText("窗口已打开")).not.toBeNull();
    const toggle = within(first!)
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-expanded") !== null)!;
    expect(toggle.getAttribute("aria-label")).toBe("小明的 Styx，1 个房间只有你的 Agent 在");
    // 只有 Agent 在的房间（kx002 你没进去过）：同一个房间的两个 Agent 并成一行，各自带状态
    const agentRoom = within(first!).getByRole("button", {
      name: /^# kx002，guest-bot · 在线、review-bot · 已离线，打开设置$/,
    });
    expect(
      [...agentRoom.querySelectorAll(".remote-agent")].map((item) => item.textContent),
    ).toEqual(["guest-bot在线", "review-bot已离线"]);
    expect(agentRoom.querySelector(".remote-agent.stopped .local-agent-dot")).not.toBeNull();
    expect(within(first!).queryByRole("button", { name: /^# 设计评审/ })).toBeNull();
    // A server with only agents is listed too: a group header and one room row, with no forget
    expect(within(agentOnly!).getAllByRole("button")).toHaveLength(2);
    expect(within(agentOnly!).queryByRole("button", { name: /忘掉/ })).toBeNull();
  });

  it("old desktop version: tapping a room you have visited opens that room in a standalone window (the other address plus # room); tapping an agent-only room opens the matching row in settings", async () => {
    const { remote } = installBridge();
    const { local } = installLocal();
    const openRemoteJoins = vi.fn();
    render(<Harness local={local} openRemoteJoins={openRemoteJoins} />);
    fireEvent.click(await screen.findByRole("button", { name: /^# 设计评审/ }));
    expect(remote.open).toHaveBeenCalledWith("http://10.0.0.2:8787/#kx001");
    fireEvent.click(screen.getByRole("button", { name: /^# 房间 general/ }));
    expect(remote.open).toHaveBeenLastCalledWith("http://10.0.0.2:8787/#general");
    fireEvent.click(screen.getByRole("button", { name: /^# 设计，10\.0\.0\.3:8787$/ }));
    expect(remote.open).toHaveBeenLastCalledWith("http://10.0.0.3:8787/#design");
    fireEvent.click(screen.getByRole("button", { name: /^# kx002/ }));
    expect(openRemoteJoins).toHaveBeenCalledWith("join-1");
    expect(remote.open).toHaveBeenCalledTimes(3);
  });

  it('right-click and the touch "..." both open this row\'s menu (open in new window, forget this server), carrying this item', async () => {
    installBridge();
    const { local } = installLocal();
    const menu = vi.fn();
    render(<Harness local={local} openRemoteRoomMenu={menu} />);
    const design = (
      await screen.findAllByRole("button", { name: /^# 设计评审/ })
    )[0]!.closest<HTMLElement>(".room-item")!;
    fireEvent.contextMenu(design, { clientX: 40, clientY: 80 });
    expect(menu).toHaveBeenCalledTimes(1);
    const [event, entry] = menu.mock.calls[0]! as [ReactMouseEvent<HTMLElement>, RemoteGuestRoom];
    expect(event.type).toBe("contextmenu");
    expect(entry.id).toBe("remote:http://10.0.0.2:8787#kx001");
    expect(entry.room.name).toBe("设计评审");
    expect(entry.serverName).toBe("小明的 Styx");
    expect(menu.mock.calls[0]).toHaveLength(2);
    const more = within(design).getByRole("button", { name: "设计评审 房间的更多操作" });
    fireEvent.click(more);
    expect(menu).toHaveBeenLastCalledWith(expect.anything(), entry, more);
  });

  it("groups can be collapsed: collapsing hides the agent-only rooms; remembered after refresh; tapping again expands", async () => {
    installBridge();
    const { local } = installLocal();
    render(<Harness local={local} />);
    const first = (await screen.findAllByRole("group", { name: "小明的 Styx" }))[0]!;
    const toggle = within(first)
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-expanded") !== null)!;
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(first).queryByRole("button", { name: /^# kx002/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem(storedRemoteGroupsCollapsedKey) ?? "[]")).toEqual([
      "http://10.0.0.2:8787",
    ]);
    cleanup();
    render(<Harness local={local} />);
    const again = (await screen.findAllByRole("group", { name: "小明的 Styx" }))[0]!;
    const toggleAgain = within(again)
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-expanded") !== null)!;
    expect(toggleAgain.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggleAgain);
    expect(within(again).queryByRole("button", { name: /^# kx002/ })).not.toBeNull();
  });

  it("forget on the group header: asks first, and only on confirmation tells the desktop to delete (including the rooms merged into the room list); cancelling returns focus to the forget button", async () => {
    const { remote, push } = installBridge();
    const { local } = installLocal();
    render(<Harness local={local} />);
    const group = (await screen.findAllByRole("group", { name: "小明的 Styx" }))[0]!;
    const forget = within(group).getByRole("button", { name: /^忘掉 10\.0\.0\.2:8787/ });
    fireEvent.click(forget);
    fireEvent.click(within(group).getByRole("button", { name: "取消" }));
    expect(remote.remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      within(group).getByRole("button", { name: /^忘掉 10\.0\.0\.2:8787/ }),
    );
    fireEvent.click(within(group).getByRole("button", { name: /^忘掉 10\.0\.0\.2:8787/ }));
    fireEvent.click(within(group).getByRole("button", { name: "忘掉" }));
    expect(remote.remove).toHaveBeenCalledWith("http://10.0.0.2:8787");
    // The desktop pushed a new list: the forgotten server is gone, and so are the two rows merged into the room list; 10.0.0.3 is still there
    push(servers.slice(1));
    expect(screen.queryByRole("group", { name: "小明的 Styx" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^# 设计评审/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^# 设计，10\.0\.0\.3:8787$/ })).toBeTruthy();
  });

  it("old desktop version has no room data: no merged-in rooms, no servers listed; opened in a browser the whole block does not appear", async () => {
    installBridge([
      {
        origin: "http://old:8787",
        host: "old:8787",
        url: "http://old:8787/",
        lastOpenedAt: "",
        open: false,
      },
    ]);
    const { local } = installLocal(new Error("no api"));
    render(<Harness local={local} />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole("group", { name: "别人的服务器" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^#/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /ops-bot/ })).toBeNull();
    cleanup();
    delete window.styxroomDesktop;
    render(<Harness local={local} />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole("group", { name: "别人的服务器" })).toBeNull();
    expect(document.querySelector(".room-list")?.childElementCount).toBe(0);
  });
});

describe("whether the other-servers part has arrived", () => {
  it("only counts as arrived once the servers the desktop remembers are fetched (the room list only freezes its order then); in a browser it is always arrived", async () => {
    let resolve: ((list: DesktopRemoteServer[]) => void) | undefined;
    installBridge(
      new Promise<DesktopRemoteServer[]>((done) => {
        resolve = done;
      }),
    );
    const { local } = installLocal([]);
    const states: boolean[] = [];
    render(<Harness local={local} onState={(state) => states.push(state.ready)} />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(states.at(-1)).toBe(false);
    expect(document.querySelector(".remote-room")).toBeNull();
    await act(() => resolve!(servers));
    expect(states.at(-1)).toBe(true);
    expect(document.querySelectorAll(".remote-room")).toHaveLength(3);
    cleanup();
    delete window.styxroomDesktop;
    states.length = 0;
    render(<Harness local={local} onState={(state) => states.push(state.ready)} />);
    expect(states.at(-1)).toBe(true);
    expect(document.querySelector(".remote-room")).toBeNull();
  });

  it("if it cannot be fetched, do not wait forever: treat it as arrived and list as usual (just with no rooms from other servers)", async () => {
    installBridge(Promise.reject(new Error("ipc failed")));
    const { local } = installLocal([]);
    const states: boolean[] = [];
    render(<Harness local={local} onState={(state) => states.push(state.ready)} />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(states.at(-1)).toBe(true);
  });
});

describe("stale data for other people's rooms", () => {
  it("the other page is open but has not reported since this load: the tag carries a small clock, hovering makes clear the page has not reported, not that it is unopened", async () => {
    installBridge([
      {
        origin: "http://10.0.0.2:8787",
        host: "10.0.0.2:8787",
        url: "http://10.0.0.2:8787/#kx001",
        lastOpenedAt: "2026-12-04T09:00:00Z",
        open: true,
        rooms: [room("kx001", { name: "设计评审" })],
      },
    ]);
    const { local } = installLocal([]);
    render(<Harness local={local} />);
    const item = (await screen.findAllByRole("button", { name: /^# 设计评审/ }))[0]!.closest(
      ".room-item",
    )!;
    const tag = item.querySelector<HTMLElement>(".room-item-remote")!;
    expect(tag.getAttribute("data-stale")).toBe("silent");
    expect(tag.querySelectorAll("svg")).toHaveLength(2);
    // The mouse moves from the room name onto the tag: only the tag's tip shows (the whole row's tip outside gives way)
    expect(await hoverTooltip(tag, { from: tag.previousElementSibling! })).toBe(
      "10.0.0.2:8787，已经打开，但对方页面还没汇报房间：可能停在登录页，或是旧版本的网页，没汇报过",
    );
  });
});

describe("placed on the right of the main window (new desktop version)", () => {
  /** New desktop version: adds the methods for placing on the right of the main window; show does not answer yet, to see how it looks after a tap and before the desktop answers */
  function installEmbedBridge(list: DesktopRemoteServer[]) {
    let answer: ((where: string) => void) | undefined;
    const embed = {
      show: vi.fn(
        () =>
          new Promise<"embedded" | "window" | "local">((resolve) => {
            answer = resolve as (where: string) => void;
          }),
      ),
      frame: vi.fn(),
      openWindow: vi.fn(async () => true),
      onSidebarToggle: vi.fn(() => () => undefined),
    };
    const bridge = installBridge(list, embed);
    return { ...bridge, embed, answer: (where: string) => act(async () => answer?.(where)) };
  }

  it("on opening it tells the desktop at once that this page can place other people's rooms on the right; tapping a room places it on the right and this row is marked current at once", async () => {
    // The new desktop version states window explicitly: what is open is placed on the right, not a standalone window
    const { remote, embed, push, answer } = installEmbedBridge([
      { ...servers[0]!, window: false },
      servers[1]!,
    ]);
    const { local } = installLocal([]);
    let state: RemoteServersState | undefined;
    render(<Harness local={local} onState={(next) => (state = next)} />);
    const button = await screen.findByRole("button", { name: /^# 设计评审/ });
    expect(embed.frame).toHaveBeenCalledWith(null);
    // No standalone window open: hovering says "Open", not mentioning a standalone window
    expect(await hoverTooltip(button)).toMatch(/^打开 # 设计评审/);
    fireEvent.click(button);
    expect(embed.show).toHaveBeenCalledWith({ origin: "http://10.0.0.2:8787", roomId: "kx001" });
    expect(remote.open).not.toHaveBeenCalled();
    // The desktop has not answered yet: show what was tapped first
    expect(row(/^# 设计评审/).classList.contains("active")).toBe(true);
    expect(button.getAttribute("aria-current")).toBe("true");
    expect(state?.shown).toEqual({ origin: "http://10.0.0.2:8787", roomId: "kx001" });
    // The desktop pushed a new list and answered: follow what it says
    push([
      { ...servers[0]!, open: true, window: false, shown: true, shownRoom: "kx001" },
      servers[1]!,
    ]);
    await answer("embedded");
    expect(row(/^# 设计评审/).classList.contains("active")).toBe(true);
    expect(row(/^# 房间 general/).classList.contains("active")).toBe(false);
    // Placed on the right does not count as "a window is open": no window dot
    expect(row(/^# 房间 general/).querySelector(".remote-server-open-dot")).toBeNull();
    // Switch back to local
    act(() => state!.showLocal());
    expect(embed.show).toHaveBeenLastCalledWith(null);
    expect(row(/^# 设计评审/).classList.contains("active")).toBe(false);
    push([{ ...servers[0]!, open: true, window: false }, servers[1]!]);
    await answer("local");
    expect(state?.shown).toBeUndefined();
  });

  it('that server has a standalone window open: tapping switches to that window and the right of the main window stays put; "Open in new window" goes through a standalone window', async () => {
    const { embed } = installEmbedBridge([{ ...servers[0]!, open: true, window: true }]);
    const { local } = installLocal([]);
    let state: RemoteServersState | undefined;
    render(<Harness local={local} onState={(next) => (state = next)} />);
    const button = await screen.findByRole("button", { name: /^# 设计评审/ });
    expect(await hoverTooltip(button)).toMatch(/^在单独的窗口里打开 # 设计评审/);
    fireEvent.click(button);
    expect(embed.show).toHaveBeenCalledWith({ origin: "http://10.0.0.2:8787", roomId: "kx001" });
    expect(row(/^# 设计评审/).classList.contains("active")).toBe(false);
    expect(state?.shown).toBeUndefined();
    act(() => state!.openWindow("http://10.0.0.2:8787/#kx001"));
    expect(embed.openWindow).toHaveBeenCalledWith("http://10.0.0.2:8787/#kx001");
  });
});
