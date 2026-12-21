// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { pluginChannel } from "./plugin-channel";

const list = { method: "records.list", params: { resource: "notes" } } as const;
const update = {
  type: "plugin.records.changed",
  pluginId: "demo",
  roomId: "one",
  id: "a",
  resource: "notes",
  version: 2,
  operation: "update",
} as const;

it("routes only matching room and plugin changes and drops stale responses after reconnect", async () => {
  const send = vi.fn();
  const ref = { current: { readyState: WebSocket.OPEN, send } as unknown as WebSocket };
  const channel = pluginChannel(ref);
  expect(channel).toBe(pluginChannel(ref));
  const changed = vi.fn();
  const off = channel.watch("one", "demo", changed);
  channel.attach("one");
  channel.receive({ ...update, pluginId: "other" });
  channel.receive({ ...update, roomId: "two" });
  channel.receive(update);
  expect(changed.mock.calls).toEqual([[{ type: "resync" }], [update]]);
  const pending = channel.call("one", "demo", list);
  const requestId = JSON.parse(send.mock.calls[0]![0]).requestId;
  const response = {
    type: "plugin.result",
    roomId: "one",
    requestId,
    result: { records: [] },
  } as const;
  channel.receive({ ...response, roomId: "two" });
  channel.disconnect();
  await expect(pending).rejects.toMatchObject({ code: "DISCONNECTED" });
  await expect(channel.call("one", "demo", list)).rejects.toMatchObject({ code: "DISCONNECTED" });
  channel.attach("two");
  channel.receive(response);
  await expect(channel.call("one", "demo", list)).rejects.toMatchObject({ code: "DISCONNECTED" });
  expect(changed).toHaveBeenCalledTimes(2);
  channel.attach("one");
  expect(changed).toHaveBeenLastCalledWith({ type: "resync" });
  off();
  channel.receive(update);
  expect(changed).toHaveBeenCalledTimes(3);
  const next = channel.call("one", "demo", list);
  channel.receive(response);
  const id = JSON.parse(send.mock.calls[1]![0]).requestId;
  channel.receive({
    ...response,
    requestId: id,
    error: { code: "PERMISSION_DENIED", message: "Revoked" },
  });
  await expect(next).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
});

it("bounds outstanding calls, cleans up timeouts and recovers from send failures", async () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    const channel = pluginChannel({
      current: { readyState: WebSocket.OPEN, send } as unknown as WebSocket,
    });
    channel.attach("one");
    const calls = Array.from({ length: 32 }, () => channel.call("one", "demo", list));
    await expect(channel.call("one", "demo", list)).rejects.toMatchObject({
      code: "LIMIT_EXCEEDED",
    });
    const all = Promise.allSettled(calls);
    vi.advanceTimersByTime(12000);
    expect((await all).every((item) => item.status === "rejected")).toBe(true);
    send.mockImplementationOnce(() => {
      throw Error("Offline");
    });
    await expect(channel.call("one", "demo", list)).rejects.toMatchObject({ code: "DISCONNECTED" });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
