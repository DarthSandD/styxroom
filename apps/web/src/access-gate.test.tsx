// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessGate, deviceName } from "./access-gate";

describe("AccessGate", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps retrying while the server is unreachable and moves on once it answers", async () => {
    vi.useFakeTimers();
    let up = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!up) throw new TypeError("Failed to fetch");
        return new Response(JSON.stringify({ role: "none", reason: "no_invite" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    render(<AccessGate />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("连接失败")).toBeTruthy();
    expect(screen.getByText("正在自动重试，服务恢复后会直接进入。")).toBeTruthy();
    // 连不上时登不进去，不给「房主登录」入口
    expect(screen.queryByRole("button", { name: "房主登录" })).toBeNull();

    up = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByText("需要邀请")).toBeTruthy();
  });

  it("times out a request that never answers instead of leaving the splash forever", async () => {
    vi.useFakeTimers();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      ),
    );
    render(<AccessGate />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(screen.getByText("连接失败")).toBeTruthy();
    expect(
      screen.getByText("等待 Styx Server 响应超时，请确认服务已启动并检查网络。"),
    ).toBeTruthy();
    expect(screen.getByText("正在自动重试，服务恢复后会直接进入。")).toBeTruthy();
  });

  it("does not overlap slow retries or overwrite a recovered access state", async () => {
    vi.useFakeTimers();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    let finishRetry: ((response: Response) => void) | undefined;
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishRetry = resolve;
          }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<AccessGate />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      finishRetry!(
        new Response(JSON.stringify({ role: "none", reason: "no_invite" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText("需要邀请")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("queues a manual retry behind an in-flight request without losing the action", async () => {
    vi.useFakeTimers();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    let finishRetry: ((response: Response) => void) | undefined;
    const access = () =>
      new Response(JSON.stringify({ role: "none", reason: "no_invite" }), {
        headers: { "Content-Type": "application/json" },
      });
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishRetry = resolve;
          }),
      )
      .mockImplementationOnce(async () => access());
    vi.stubGlobal("fetch", fetchMock);
    render(<AccessGate />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      finishRetry!(access());
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByText("需要邀请")).toBeTruthy();
  });

  it("redeems a login link once, keeps the device token and strips it from the address bar", async () => {
    localStorage.clear();
    window.history.replaceState(null, "", "/?login=hoi_ticket#build");
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(String(url));
        const json = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        if (String(url).endsWith("/api/owner-login")) {
          expect(JSON.parse(String(init?.body))).toMatchObject({ ticket: "hoi_ticket" });
          return json({ token: "hod_device" });
        }
        if (String(url).endsWith("/api/access")) {
          const auth = new Headers(init?.headers).get("authorization");
          return json(
            auth === "Bearer hod_device"
              ? { role: "owner", joinToken: "hod_device" }
              : { role: "none", reason: "no_invite" },
          );
        }
        return json({}, 503);
      }),
    );
    render(<AccessGate />);
    await vi.waitFor(() => expect(localStorage.getItem("styxroom.owner-token")).toBe("hod_device"));
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#build");
    expect(calls.filter((url) => url.endsWith("/api/owner-login"))).toHaveLength(1);
  });

  it("explains an expired login link instead of silently showing the invite page", async () => {
    localStorage.clear();
    window.history.replaceState(null, "", "/?login=hoi_old#build");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("/api/owner-login")
          ? new Response(JSON.stringify({ error: "登录链接无效、已过期或已经用过。" }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            })
          : new Response(JSON.stringify({ role: "none", reason: "no_invite" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
      ),
    );
    render(<AccessGate />);
    await screen.findByText("登录链接无效、已过期或已经用过。");
    expect(localStorage.getItem("styxroom.owner-token")).toBeNull();
  });

  it("names the device by system and app", () => {
    expect(
      deviceName(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Lark/7.30.0",
      ),
    ).toBe("iPhone · 飞书");
    expect(
      deviceName(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      ),
    ).toBe("Windows · Chrome");
  });

  describe("#local=<密钥> 本机兑换与无凭证降级", () => {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    it("URL 带 #local=<密钥> 时 POST /api/local/exchange 兑换 cookie、清掉地址栏 fragment 并清掉旧房主与访客令牌", async () => {
      localStorage.clear();
      localStorage.setItem("styxroom.owner-token", "hod_stale");
      localStorage.setItem("styxroom.guest-token", "guest_stale");
      window.history.replaceState(null, "", "/#local=secret-hex-value");
      let exchanged = false;
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/api/local/exchange")) {
          expect(init?.method).toBe("POST");
          expect(init?.credentials).toBe("include");
          expect(JSON.parse(String(init?.body))).toEqual({ secret: "secret-hex-value" });
          exchanged = true;
          return json({ ok: true });
        }
        if (String(url).endsWith("/api/access")) {
          expect(init?.credentials).toBe("include");
          expect((init?.headers as Record<string, string>)?.Authorization).toBeUndefined();
          if (exchanged) expect(window.location.hash).toBe("");
          return json(
            exchanged ? { role: "owner", joinToken: "jt" } : { role: "none", reason: "no_invite" },
          );
        }
        if (String(url).endsWith("/api/meta")) {
          return json({
            name: "StyxRoom",
            roomId: "general",
            httpUrl: "http://127.0.0.1:8787",
            wsUrl: "ws://127.0.0.1:8787/ws",
            mcpUrl: "http://127.0.0.1:8787/mcp",
          });
        }
        return json({}, 404);
      });
      vi.stubGlobal("fetch", fetchMock);
      render(<AccessGate />);
      await vi.waitFor(() => {
        expect(localStorage.getItem("styxroom.owner-token")).toBeNull();
        expect(localStorage.getItem("styxroom.guest-token")).toBeNull();
      });
      expect(exchanged).toBe(true);
      expect(window.location.hash).not.toContain("local=");
    });

    it("兑换失败或无凭证手动打开 localhost 时不白屏、不卡住，显示「房主登录」", async () => {
      localStorage.clear();
      window.history.replaceState(null, "", "/#local=expired-secret");
      const fetchMock = vi.fn(async (url: string) => {
        if (String(url).endsWith("/api/local/exchange")) return json({ error: "invalid" }, 401);
        if (String(url).endsWith("/api/access"))
          return json({ role: "none", reason: "no_invite", ownerPassword: true });
        return json({}, 404);
      });
      vi.stubGlobal("fetch", fetchMock);
      render(<AccessGate />);
      expect(await screen.findByText("需要邀请")).toBeTruthy();
      expect(window.location.hash).toBe("");
      const ownerBtn = screen.getByRole("button", { name: "房主登录" });
      expect(ownerBtn).toBeTruthy();
      fireEvent.click(ownerBtn);
      expect(await screen.findByLabelText("房主密码")).toBeTruthy();
      const hint = await screen.findByText(/文件 → 在浏览器中打开/);
      expect(hint.textContent).toContain("styx open");
      expect(hint.textContent).not.toContain("`");
    });
  });
});
