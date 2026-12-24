// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Participant } from "@styxroom/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuestAgentDialog, GuestMemberActions, InviteDialog } from "./invite-dialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("InviteDialog", () => {
  it("lets guests see agents' activity by default and sends the switch with the invite", async () => {
    const user = userEvent.setup();
    const posted: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          posted.push(JSON.parse(String(init.body)));
          return new Response(
            JSON.stringify({
              token: "stx_x",
              invite: {
                id: "00000000-0000-4000-8000-000000000001",
                roomId: "general",
                createdAt: new Date().toISOString(),
                expiresAt: null,
                allowAgents: false,
                showTrace: false,
                uses: 0,
              },
            }),
            { status: 201 },
          );
        }
        return new Response(JSON.stringify({ invites: [] }), { status: 200 });
      }),
    );
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
    render(
      <InviteDialog
        base="http://styx"
        adminToken="t"
        roomId="general"
        linkFor={(token) => `http://styx/#invite=${token}`}
        onClose={() => {}}
      />,
    );
    const trace = screen.getByRole("switch", { name: /让对方看到 Agent 的执行过程/ });
    expect(trace.getAttribute("aria-checked")).toBe("true");
    await user.click(trace);
    expect(trace.getAttribute("aria-checked")).toBe("false");
    await user.click(screen.getByRole("button", { name: /生成/ }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ allowAgents: false, showTrace: false });
  });
});

describe("InviteDialog 在局域网关着时", () => {
  it("不生成新链接、给去打开的按钮；已有的邀请照样能看、能撤销，但不给复制", async () => {
    const user = userEvent.setup();
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? "GET" });
        if (init?.method) return new Response("{}", { status: 200 });
        return new Response(
          JSON.stringify({
            invites: [
              {
                id: "00000000-0000-4000-8000-000000000002",
                roomId: "general",
                createdAt: new Date().toISOString(),
                expiresAt: null,
                allowAgents: false,
                showTrace: true,
                uses: 0,
                token: "stx_old",
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );
    const openSettings = vi.fn();
    render(
      <InviteDialog
        base="http://styx"
        adminToken="t"
        roomId="general"
        linkFor={(token) => `http://127.0.0.1:8799/#general?invite=${token}`}
        lanBlocked={{ openSettings }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(/局域网访问已关闭，别的设备上的人打不开邀请链接/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /生成/ })).toBeNull();
    expect(screen.queryByText(/127\.0\.0\.1/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "去打开" }));
    expect(openSettings).toHaveBeenCalledTimes(1);

    await screen.findByRole("button", { name: "撤销" });
    expect(screen.queryByRole("button", { name: "复制链接" })).toBeNull();
    expect(screen.getByRole("button", { name: "续期" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
  });
});

describe("InviteDialog 撤销邀请", () => {
  it("已经有人用过的链接，撤销前在确认弹窗里写明会断开几个人", async () => {
    const user = userEvent.setup();
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? "GET" });
        if (init?.method) return new Response("{}", { status: 200 });
        return new Response(
          JSON.stringify({
            invites: [
              {
                id: "00000000-0000-4000-8000-000000000003",
                roomId: "general",
                createdAt: new Date().toISOString(),
                expiresAt: null,
                allowAgents: false,
                showTrace: true,
                uses: 2,
                token: "stx_used",
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );
    const onClose = vi.fn();
    render(
      <InviteDialog
        base="http://styx"
        adminToken="t"
        roomId="general"
        linkFor={(token) => `http://styx/#invite=${token}`}
        onClose={onClose}
      />,
    );
    const revoke = await screen.findByRole("button", { name: "撤销" });
    await user.click(revoke);
    let dialog = await screen.findByRole("alertdialog", { name: "撤销这个邀请链接？" });
    expect(dialog.textContent).toContain("凭它加入的 2 人会立即被断开。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    // Esc 只关确认弹窗，邀请弹窗还在
    await user.click(revoke);
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    await user.click(revoke);
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
  });
});

describe('GuestMemberActions member-row guest "..." popover', () => {
  /** An agent guest bob brought in: the popover offers pause / resume and remove */
  function guestAgent(): Participant {
    return {
      id: "00000000-0000-4000-8000-000000000004",
      roomId: "general",
      username: "bob-codex",
      type: "agent",
      status: "online",
      joinedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      access: {
        kind: "guest",
        sessionId: "00000000-0000-4000-8000-0000000000e1",
        expiresAt: null,
        sponsorName: "bob",
      },
    };
  }

  it("Esc only closes this popover: it no longer bubbles to window and takes the open outer dialog with it; Enter and Space still do not reach the member row (rd #13881)", async () => {
    const user = userEvent.setup();
    // Outer dialogs (invite members and the like) close themselves via the window keydown; the member row is the outer layer's React onKeyDown
    const onWindowKey = vi.fn();
    const onRowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      render(
        <div onKeyDown={onRowKey}>
          <GuestMemberActions
            participant={guestAgent()}
            base="http://styx"
            adminToken="t"
            now={Date.now()}
            onError={() => undefined}
          />
        </div>,
      );
      const trigger = screen.getByRole("button", { name: "管理 Agent bob-codex" });
      await user.click(trigger);
      const popover = screen.getByRole("dialog", { name: "管理访客 bob-codex" });
      expect(within(popover).getByRole("button", { name: "暂停" })).toBeTruthy();
      // While the popover is open, other keys travel up as usual
      await user.keyboard("{ArrowDown}");
      expect(onRowKey).toHaveBeenCalledTimes(1);
      expect(onWindowKey).toHaveBeenCalledTimes(1);
      expect(onWindowKey.mock.calls[0]![0].key).toBe("ArrowDown");
      // Esc: the popover closes; the member-row layer still receives it, window receives nothing
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onRowKey).toHaveBeenCalledTimes(2);
      expect(onRowKey.mock.calls[1]![0].key).toBe("Escape");
      expect(onWindowKey).toHaveBeenCalledTimes(1);
      // Once the popover is closed, Esc is no longer intercepted
      await user.keyboard("{Escape}");
      expect(onWindowKey).toHaveBeenCalledTimes(2);
      expect(onWindowKey.mock.calls[1]![0].key).toBe("Escape");
      expect(onRowKey).toHaveBeenCalledTimes(3);
      // Enter and Space are not handed to the outer row (the member row would treat them as tapping the whole row); with the key on the "..." button, it still taps it
      await user.click(trigger);
      expect(screen.getByRole("dialog", { name: "管理访客 bob-codex" })).toBeTruthy();
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("dialog")).toBeNull();
      await user.keyboard(" ");
      expect(screen.getByRole("dialog", { name: "管理访客 bob-codex" })).toBeTruthy();
      expect(onRowKey).toHaveBeenCalledTimes(3);
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });
});

describe("GuestAgentDialog writable runtimes", () => {
  it.each(["MiniMax Code", "Hermes Agent"])(
    "requires explicit workspace permission before generating a guest command for %s",
    async (label) => {
      const user = userEvent.setup();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                username: "guest",
                expiresAt: null,
                command:
                  "styx join --server http://styx:8787 --room build --name guest --token styx_agent12345",
              }),
              { status: 201 },
            ),
        ),
      );
      render(
        <GuestAgentDialog
          base="http://styx:8787"
          guestToken="styx_guest"
          expiresAt={null}
          onClose={vi.fn()}
        />,
      );
      await user.type(screen.getByLabelText(/Agent 名字/), "guest");
      await user.click(screen.getByRole("combobox", { name: /用哪个 Agent/ }));
      await user.click(await screen.findByRole("option", { name: label }));
      const submit = screen.getByRole("button", { name: "生成接入命令" }) as HTMLButtonElement;
      expect(submit.disabled).toBe(true);
      await user.click(screen.getByRole("checkbox", { name: /工作区权限/ }));
      await user.click(submit);
      expect(await screen.findByText(/--access workspace --cwd \. --background/)).toBeTruthy();
    },
  );
});
