// @vitest-environment jsdom
import { PluginAccessEditor } from "./plugin-access";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalPlugin, PluginSummary } from "@styxroom/protocol";
import {
  PluginSidePanel,
  PluginsSettingsPanel,
  pluginLayout,
  pluginPanelKey,
  type LocalPluginsApi,
} from "./plugins";

const summary: PluginSummary = {
  id: "dice",
  name: "骰子",
  version: "0.1.0",
  description: "",
  permissions: ["members:read", "composer:write"],
  panels: [{ id: "main", title: "骰子", entry: "panel.html" }],
  commands: [{ name: "roll", description: "掷骰子", panel: "main" }],
};

const context = {
  roomId: "general",
  locale: "zh-CN",
  theme: "dark" as const,
  viewer: "owner" as const,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("右侧栏插件面板", () => {
  it("凭登录换限时地址，iframe 无同源沙箱；加载后把 / 命令交给面板", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ url: "/api/plugin-frames/tok/panel.html" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const props = {
      plugins: [summary],
      active: undefined,
      setActive: vi.fn(),
      base: "http://styx.test",
      authToken: "token",
      roomId: "general",
      context,
      api: { messages: vi.fn(() => []), members: vi.fn(() => []), insertIntoComposer: vi.fn() },
    };
    const { container, rerender } = render(<PluginSidePanel {...props} command={undefined} />);
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledWith(
      "http://styx.test/api/rooms/general/plugins/dice/panels/main/frame",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer token" },
      }),
    );
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("src")).toBe("http://styx.test/api/plugin-frames/tok/panel.html");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    // 权限说明随面板一起显示
    expect(screen.getByText("读取房间成员 · 往输入框里填文字")).toBeTruthy();

    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const command = {
      key: pluginPanelKey("dice", "main"),
      name: "roll",
      args: "2d6",
      nonce: 1,
      roomId: props.roomId,
      onDelivered: vi.fn(),
    };
    // 面板还没加载完：先存着
    rerender(<PluginSidePanel {...props} command={command} />);
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ event: "command" }), "*");
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledWith(
      { styxroom: 1, kind: "event", event: "command", data: { name: "roll", args: "2d6" } },
      "*",
    );
    expect(command.onDelivered).toHaveBeenCalledOnce();
    rerender(<PluginSidePanel {...props} command={{ ...command, roomId: "other", nonce: 2 }} />);
    expect(command.onDelivered).toHaveBeenCalledOnce();
    // 同一个 nonce 不重复送；再输一次（新 nonce）照送
    post.mockClear();
    rerender(<PluginSidePanel {...props} command={{ ...command }} />);
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ event: "command" }), "*");
    rerender(<PluginSidePanel {...props} command={{ ...command, nonce: 2 }} />);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ event: "command" }), "*");
  });

  it("面板地址取不到时说明原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    render(
      <PluginSidePanel
        plugins={[summary]}
        active={undefined}
        setActive={vi.fn()}
        command={undefined}
        base=""
        authToken="token"
        roomId="general"
        context={context}
        api={{ messages: () => [], members: () => [], insertIntoComposer: vi.fn() }}
      />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("404");
  });
});

function localPlugin(patch: Partial<LocalPlugin> = {}): LocalPlugin {
  return {
    id: "dice",
    name: "骰子",
    version: "0.2.0",
    description: "掷骰子",
    dir: "/data/plugins/dice",
    requested: ["members:read", "composer:write"],
    guests: false,
    panels: [{ id: "main", title: "骰子", entry: "panel.html" }],
    commands: [{ name: "roll", description: "掷骰子", panel: "main" }],
    mcpServers: [
      {
        name: "dice",
        command: "node",
        args: ["./mcp.mjs"],
        description: "给 Agent 一个 roll_dice 工具",
        providers: [],
        state: "pending",
      },
    ],
    state: "needs-approval",
    ...patch,
  };
}

function settingsApi(plugins: LocalPlugin[]): LocalPluginsApi & {
  plugins: ReturnType<typeof vi.fn>;
} {
  return {
    plugins: vi.fn(async () => ({
      dir: "/data/plugins",
      mcpProviders: ["claude", "codex"] as const,
      plugins,
    })) as never,
    grantPlugin: vi.fn(async () => plugins[0]!),
    revokePlugin: vi.fn(async () => undefined),
    setPluginMcp: vi.fn(async () => plugins[0]!),
  };
}

describe("设置 · 插件", () => {
  it("keeps the selected room across approvals and permission saves in either order", async () => {
    const rooms = ["general", "lab-12"].map((id) => ({
      id,
      name: id,
      createdAt: "2026-01-01T00:00:00.000Z",
    }));
    let plugin = localPlugin({ apiVersion: 2, revision: "r1", guests: true, mcpServers: [] });
    let version = 0;
    const api: LocalPluginsApi = {
      ...settingsApi([]),
      plugins: async () => ({ dir: "/plugins", mcpProviders: [], plugins: [plugin], rooms }),
      grantPlugin: async (_, approval) => {
        plugin = {
          ...plugin,
          state: "enabled",
          grant: {
            rooms: approval!.rooms,
            grantedAt: new Date(++version).toISOString(),
            version: "1.0.0",
            permissions: plugin.requested,
          },
        };
        return plugin;
      },
    };
    render(<PluginsSettingsPanel api={api} />);
    fireEvent.click(await screen.findByText("批准并启用"));
    await screen.findByText("保存权限");
    const picker = () => screen.getByRole("combobox", { name: "启用房间" });
    const changeRoom = (id: string) => {
      fireEvent.click(picker());
      fireEvent.click(screen.getByRole("option", { name: new RegExp("#" + id) }));
    };
    changeRoom("lab-12");
    fireEvent.click(screen.getByLabelText("访客 · 查看"));
    fireEvent.click(screen.getByText("在此房间启用"));
    await screen.findByText("在此房间停用");
    expect(picker().textContent).toContain("#lab-12");
    changeRoom("general");
    expect((screen.getByLabelText("访客 · 查看") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText("房主的 Agent · 查看"));
    fireEvent.click(screen.getByText("保存权限"));
    await screen.findByText("已批准 骰子。");
    expect(picker().textContent).toContain("#general");
    expect(plugin.grant?.rooms).toMatchObject([
      { roomId: "lab-12", guest: ["read"], agent: [] },
      { roomId: "general", guest: [], agent: ["read"] },
    ]);
  });

  it("列出权限说明，批准后刷新；MCP 要先批准插件", async () => {
    const api = settingsApi([localPlugin()]);
    render(<PluginsSettingsPanel api={api} />);
    expect(await screen.findByText("读取房间成员")).toBeTruthy();
    expect(screen.getByText("只填进输入框，发不发由你决定；插件不能替你发消息。")).toBeTruthy();
    expect(screen.getByText("只有你（访客看不到）")).toBeTruthy();
    expect(screen.getByText("先批准插件，再确认 MCP。")).toBeTruthy();
    // 整组放在 disabled 的 fieldset 里
    expect(screen.getByRole("checkbox", { name: "Claude Code" }).matches(":disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    await waitFor(() => expect(api.grantPlugin).toHaveBeenCalledWith("dice"));
    await waitFor(() => expect(api.plugins).toHaveBeenCalledTimes(2));
  });

  it("升级多申请的权限标出「新增」，按钮变成重新批准", async () => {
    const api = settingsApi([
      localPlugin({
        requested: ["members:read", "room:read"],
        grant: { permissions: ["members:read"], version: "0.1.0", grantedAt: "x" },
      }),
    ]);
    render(<PluginsSettingsPanel api={api} />);
    expect(await screen.findByText("新增")).toBeTruthy();
    expect(screen.getByText("新版本多申请了权限，重新批准前整个插件停用。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重新批准" })).toBeTruthy();
  });

  it("撤销要确认；逐个勾选运行时写入 MCP", async () => {
    const api = settingsApi([
      localPlugin({
        state: "enabled",
        grant: {
          permissions: ["members:read", "composer:write"],
          version: "0.2.0",
          grantedAt: "x",
        },
      }),
    ]);
    render(<PluginsSettingsPanel api={api} />);
    const revoke = await screen.findByRole("button", { name: "撤销" });
    fireEvent.click(revoke);
    let dialog = await screen.findByRole("alertdialog", { name: "撤销 骰子？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.revokePlugin).not.toHaveBeenCalled();
    fireEvent.click(revoke);
    dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(api.revokePlugin).toHaveBeenCalledWith("dice"));

    const save = await screen.findByRole("button", { name: "全部移除" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole("checkbox", { name: "Codex CLI" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "确认写入" }));
    await waitFor(() => expect(api.setPluginMcp).toHaveBeenCalledWith("dice", "dice", ["codex"]));
  });

  it("旧版 Server 没有接口时说明原因", async () => {
    const api = settingsApi([]);
    api.plugins.mockRejectedValue(Object.assign(new Error("x"), { status: 404 }));
    render(<PluginsSettingsPanel api={api} />);
    expect(await screen.findByText(/没有开放插件/)).toBeTruthy();
  });
});

it("pins a single panel and keeps sibling panels and legacy plugins reachable", () => {
  const panel = {
    id: "issues",
    title: "测试",
    entry: "issues.html",
    placement: "side-tab",
  } as const;
  const testing = {
    ...summary,
    id: "testing",
    apiVersion: 2,
    pinned: true,
    panels: [...summary.panels, panel],
  };
  const result = pluginLayout([summary, testing]);
  expect(result.pinned?.key).toBe("testing/issues");
  expect(result.rest.map((p) => p.panels)).toEqual([summary.panels, summary.panels]);
  expect(pluginLayout([summary, { ...testing, pinned: false }]).pinned).toBeUndefined();
});

it("limits default access to the owner and drops write permissions when read access is removed", () => {
  const plugin = localPlugin({
    apiVersion: 2,
    guests: true,
    revision: "r1",
    resources: [
      {
        name: "notes",
        fields: [{ name: "title", type: "text", maxLength: 100 }],
        actions: [{ name: "add", operation: "create", fields: ["title"] }],
      },
    ],
  });
  const room = { id: "general", name: "general", createdAt: "2026-01-01T00:00:00.000Z" };
  const save = vi.fn();
  render(
    <PluginAccessEditor plugin={plugin} rooms={[room]} others={[]} save={save} busy={false} />,
  );
  const apply = () => fireEvent.click(screen.getByText("批准并启用"));
  apply();
  const scope = {
    roomId: room.id,
    createdAt: room.createdAt,
    pin: false,
    owner: ["read", "create"],
    agent: [],
    guest: [],
    guestAgent: [],
  };
  expect(save).toHaveBeenCalledWith({ revision: "r1", previous: null, rooms: [scope] });
  fireEvent.click(screen.getByLabelText("房主的 Agent · 新建"));
  apply();
  expect(save.mock.calls[1]![0].rooms).toEqual([{ ...scope, agent: ["read", "create"] }]);
  fireEvent.click(screen.getByLabelText("房主的 Agent · 查看"));
  apply();
  expect(save.mock.calls[2]![0].rooms).toEqual([scope]);
});

it("requires a fresh decision per room on upgrade without carrying over guest grants", () => {
  const rooms = ["one", "two"].map((id) => ({
    id,
    name: id,
    createdAt: "2026-01-01T00:00:00.000Z",
  }));
  const grant = {
    grantedAt: "2026-02-01T00:00:00.000Z",
    version: "1.0.0",
    revision: "before",
    permissions: [],
    rooms: rooms.map((r) => ({
      roomId: r.id,
      createdAt: r.createdAt,
      pin: false,
      owner: ["read" as const],
      agent: [],
      guest: ["read" as const],
      guestAgent: [],
    })),
  };
  const plugin = localPlugin({
    apiVersion: 2,
    guests: true,
    grant,
    revision: "after",
    resources: [],
  });
  const save = vi.fn();
  render(<PluginAccessEditor plugin={plugin} rooms={rooms} others={[]} save={save} busy={false} />);
  expect(screen.queryByText("在此房间停用")).toBeNull();
  fireEvent.click(screen.getByText("重新批准"));
  expect(save).toHaveBeenCalledWith({
    revision: "after",
    previous: grant.grantedAt,
    rooms: [{ ...grant.rooms[0], guest: [] }],
  });
});

it("discards unsaved access when a new room reuses the same id", () => {
  const plugin = localPlugin({ apiVersion: 2, guests: true, revision: "r1" });
  const save = vi.fn();
  const editor = (createdAt: string) => (
    <PluginAccessEditor
      plugin={plugin}
      rooms={[{ id: "lab", name: "lab", createdAt }]}
      others={[]}
      save={save}
      busy={false}
    />
  );
  const { rerender } = render(editor("2026-01-01T00:00:00.000Z"));
  fireEvent.click(screen.getByLabelText("访客 · 查看"));
  const createdAt = "2026-01-02T00:00:00.000Z";
  rerender(editor(createdAt));
  fireEvent.click(screen.getByText("批准并启用"));
  expect(save.mock.calls[0]![0].rooms).toMatchObject([{ roomId: "lab", createdAt, guest: [] }]);
});
