// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTunnel, Participant } from "@styxroom/protocol";
import { AgentTunnelsGroup, agentTunnelSummary, connectionName } from "./agent-tunnels-settings";
import { GuestAccessBadge, GuestMemberActions } from "./invite-dialog";
import { LocalApiError, type LocalAgentsState } from "./local-agents";

const tunnel: AgentTunnel = {
  id: "t1",
  address: "203.0.113.5:7443",
  name: "cloud-claude",
  provider: "claude",
  access: "workspace",
  model: "claude-opus",
  version: "0.9.0",
  remoteHost: "cloud-1",
  roomId: "build",
  state: "connected",
  bridge: { state: "running" },
  lastError: null,
  connectedAt: "2026-12-08T00:00:00Z",
  lastConnectedAt: "2026-12-08T00:00:00Z",
  nextRetryAt: null,
  createdAt: "2026-12-08T00:00:00Z",
};

const rooms = [
  { id: "build", name: "build" },
  { id: "design", name: "设计" },
];

const CONNECTION =
  "styxroom-agent://203.0.113.5:7443?fp=abc&code=K7Q2&name=cloud-claude&provider=claude";

afterEach(() => {
  cleanup();
});

function local(list: AgentTunnel[] = [tunnel], extra: Partial<LocalAgentsState> = {}) {
  const state = {
    enabled: true,
    canManage: true,
    agentTunnels: vi.fn(async () => list),
    createAgentTunnel: vi.fn(async () => tunnel),
    updateAgentTunnel: vi.fn(async () => tunnel),
    removeAgentTunnel: vi.fn(async () => undefined),
    ...extra,
  };
  return state as typeof state & LocalAgentsState;
}

describe("Settings · This computer · Remote agents", () => {
  it("lists connected agents: name, status, runtime, address", async () => {
    render(<AgentTunnelsGroup local={local()} rooms={rooms} defaultRoomId="build" />);
    const row = (await screen.findByText("cloud-claude")).closest("li")!;
    expect(row.getAttribute("data-agent-tunnel-id")).toBe("t1");
    expect(row.classList.contains("running")).toBe(true);
    expect(
      within(row).getByText("已连接 · 在跑 · Claude Code claude-opus · 203.0.113.5:7443"),
    ).toBeTruthy();
    expect(
      within(row).getByRole("combobox", { name: "cloud-claude 所在的房间" }).textContent,
    ).toContain("build");
    expect(within(row).getByRole("button", { name: "断开" })).toBeTruthy();
  });

  it("summary: status · runtime and model · address; no runtime before the first connection", () => {
    expect(
      agentTunnelSummary({
        ...tunnel,
        state: "retrying",
        bridge: null,
        lastError: "连不上",
      }),
    ).toBe("重连中 · Claude Code claude-opus · 203.0.113.5:7443");
    expect(
      agentTunnelSummary({
        ...tunnel,
        provider: null,
        model: null,
        state: "connecting",
        bridge: null,
      }),
    ).toBe("正在连 · 203.0.113.5:7443");
  });

  it("disconnected or errored: one line of reason, button becomes Reconnect; no reconnect when the remote rejected it", async () => {
    const api = local([
      { ...tunnel, state: "disabled", bridge: null, lastError: "房主断开了" },
      {
        ...tunnel,
        id: "t2",
        name: "other",
        state: "unauthorized",
        bridge: null,
        lastError: "配对已失效",
      },
    ]);
    render(<AgentTunnelsGroup local={api} rooms={rooms} />);
    const off = (await screen.findByText("cloud-claude")).closest("li")!;
    expect(off.classList.contains("stopped")).toBe(true);
    expect(within(off).getByText("房主断开了")).toBeTruthy();
    fireEvent.click(within(off).getByRole("button", { name: "重新连接" }));
    await waitFor(() =>
      expect(api.updateAgentTunnel).toHaveBeenCalledWith("t1", { enabled: true }),
    );
    const rejected = screen.getByText("other").closest("li")!;
    expect(rejected.classList.contains("crashed")).toBe(true);
    expect(
      within(rejected).getByText("远端不认了 · Claude Code claude-opus · 203.0.113.5:7443"),
    ).toBeTruthy();
    expect(within(rejected).queryByRole("button", { name: "重新连接" })).toBeNull();
    expect(within(rejected).queryByRole("button", { name: "断开" })).toBeNull();
  });

  it("pasting a connection string: the name pre-fills from the string, the button shows Pairing… while connecting, and the form clears and the list refreshes on success", async () => {
    let finish: (value: AgentTunnel) => void = () => {};
    const list = vi.fn(async () => [] as AgentTunnel[]);
    const api = local([], {
      agentTunnels: list,
      createAgentTunnel: vi.fn(
        () =>
          new Promise<AgentTunnel>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    render(<AgentTunnelsGroup local={api} rooms={rooms} defaultRoomId="design" />);
    const input = await screen.findByRole("textbox", { name: "接入串" });
    // Nothing connected: only the form, no list
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.change(input, { target: { value: CONNECTION } });
    const name = screen.getByRole("textbox", { name: "名字" }) as HTMLInputElement;
    expect(name.value).toBe("cloud-claude");
    expect(screen.getByRole("combobox", { name: "房间" }).textContent).toContain("设计");
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    expect(screen.getByRole("button", { name: "正在配对…" }).hasAttribute("disabled")).toBe(true);
    // The name matches the one in the string: do not send it separately, use the remote's name
    expect(api.createAgentTunnel).toHaveBeenCalledWith({
      connection: CONNECTION,
      roomId: "design",
    });
    const calls = list.mock.calls.length;
    await act(async () => finish(tunnel));
    expect((screen.getByRole("textbox", { name: "接入串" }) as HTMLInputElement).value).toBe("");
    expect(name.value).toBe("");
    expect(list.mock.calls.length).toBeGreaterThan(calls);
  });

  it("an edited name is sent; a failed pairing shows the server reason under the form", async () => {
    const api = local([], {
      createAgentTunnel: vi.fn(async () => {
        throw new LocalApiError("配对码不对或已过期", 409, "PAIR_FAILED", {});
      }),
    });
    render(<AgentTunnelsGroup local={api} rooms={rooms} defaultRoomId="build" />);
    fireEvent.change(await screen.findByRole("textbox", { name: "接入串" }), {
      target: { value: CONNECTION },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "名字" }), {
      target: { value: "cloud-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    expect((await screen.findByRole("alert")).textContent).toBe("配对码不对或已过期");
    expect(api.createAgentTunnel).toHaveBeenCalledWith({
      connection: CONNECTION,
      roomId: "build",
      name: "cloud-2",
    });
    // The string is still there; edit it and try again
    expect((screen.getByRole("textbox", { name: "接入串" }) as HTMLInputElement).value).toBe(
      CONNECTION,
    );
  });

  it("Disconnect and room change go through PATCH", async () => {
    const api = local();
    render(<AgentTunnelsGroup local={api} rooms={rooms} />);
    const row = (await screen.findByText("cloud-claude")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "断开" }));
    await waitFor(() =>
      expect(api.updateAgentTunnel).toHaveBeenCalledWith("t1", { enabled: false }),
    );
    await waitFor(() =>
      expect(within(row).getByRole("button", { name: "断开" }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(within(row).getByRole("combobox", { name: "cloud-claude 所在的房间" }));
    fireEvent.click(screen.getByRole("option", { name: "设计" }));
    await waitFor(() =>
      expect(api.updateAgentTunnel).toHaveBeenCalledWith("t1", { roomId: "design" }),
    );
  });

  it("deleting asks first; cancelling does not delete", async () => {
    const api = local();
    render(<AgentTunnelsGroup local={api} rooms={rooms} />);
    const row = (await screen.findByText("cloud-claude")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "删除" }));
    const confirm = await screen.findByRole("alertdialog", { name: "删除 cloud-claude？" });
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.removeAgentTunnel).not.toHaveBeenCalled();

    fireEvent.click(within(row).getByRole("button", { name: "删除" }));
    const again = await screen.findByRole("alertdialog");
    fireEvent.click(within(again).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.removeAgentTunnel).toHaveBeenCalledWith("t1"));
  });

  it("server without this feature (404): the whole section is hidden", async () => {
    const api = local([], {
      agentTunnels: vi.fn(async () => {
        throw new LocalApiError("Not found", 404, undefined, {});
      }),
    });
    const { container } = render(<AgentTunnelsGroup local={api} rooms={rooms} />);
    await waitFor(() => expect(api.agentTunnels).toHaveBeenCalled());
    await act(async () => undefined);
    expect(container.textContent).toBe("");
  });

  it("takes the name from the connection string", () => {
    expect(connectionName(CONNECTION)).toBe("cloud-claude");
    expect(connectionName("styxroom-agent://1.2.3.4:7443?fp=x")).toBeUndefined();
    expect(connectionName("随便写的")).toBeUndefined();
  });
});

describe("Member list · remote agents connected by the owner", () => {
  const remote: Participant = {
    id: "p1",
    roomId: "build",
    username: "cloud-claude",
    type: "agent",
    provider: "claude",
    status: "online",
    joinedAt: "2026-12-08T00:00:00Z",
    lastSeenAt: "2026-12-08T00:00:00Z",
    access: {
      kind: "guest",
      sessionId: "00000000-0000-4000-8000-000000000001",
      expiresAt: null,
      remote: true,
    },
  };

  it("shows Remote, no guest or expiry; adds a word when paused", () => {
    const { rerender } = render(<GuestAccessBadge participant={remote} now={Date.now()} />);
    expect(screen.getByText("远端")).toBeTruthy();
    expect(screen.queryByText(/访客|永久/)).toBeNull();
    rerender(
      <GuestAccessBadge
        participant={{ ...remote, access: { ...remote.access!, paused: true } }}
        now={Date.now()}
      />,
    );
    expect(screen.getByText("远端 · 已暂停")).toBeTruthy();
  });

  it("the ... menu pauses and removes it like a guest-brought agent", () => {
    render(
      <GuestMemberActions
        participant={remote}
        base="http://styx"
        adminToken="t"
        now={Date.now()}
        onError={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "管理 Agent cloud-claude" }));
    const popover = screen.getByRole("dialog");
    expect(within(popover).getByText("房主接入的远端 Agent")).toBeTruthy();
    expect(within(popover).getByRole("button", { name: "暂停" })).toBeTruthy();
    expect(within(popover).queryByRole("button", { name: "确认续期" })).toBeNull();
    fireEvent.click(within(popover).getByRole("button", { name: "移出房间" }));
    expect(
      within(popover).getByText("它会被立即断开；要再进来，在设置里给它重新选房间。"),
    ).toBeTruthy();
  });
});
