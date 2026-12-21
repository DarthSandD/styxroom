import { it, expect, vi } from "vitest";
import { createPluginClient } from "./plugin-sdk.js";

function setup() {
  const listeners = new Set<(event: MessageEvent) => void>();
  const parent = { postMessage: vi.fn() };
  const mock = {
    parent,
    setTimeout,
    clearTimeout,
    addEventListener: (_: string, fn: (event: MessageEvent) => void) => {
      listeners.add(fn);
    },
    removeEventListener: vi.fn((_: string, fn: (event: MessageEvent) => void) => {
      listeners.delete(fn);
    }),
  };
  const frame = mock as unknown as Window;
  const receive = (data: object, source: object = parent) => {
    for (const listener of listeners)
      listener({ source, data: { styxroom: 1, ...data } } as MessageEvent);
  };
  return { client: createPluginClient(frame), receive, parent, frame };
}
it("accepts responses only from its parent and recognizes a legacy host", async () => {
  const { client, receive, parent, frame } = setup();
  const capability = client.host.has("actions.run");
  expect(parent.postMessage).toHaveBeenCalledWith(
    { styxroom: 1, id: 1, kind: "request", method: "host.has", params: { method: "actions.run" } },
    "*",
  );
  receive({ kind: "result", id: 1, result: true }, {});
  receive({ kind: "error", id: 1, code: "UNKNOWN_METHOD", message: "No such method" });
  expect(await capability).toBe(false);
  const get = client.records.list({ resource: "issues" });
  const other = client.storage.get("filter");
  receive({ kind: "result", id: 3, result: { value: "x" } });
  expect(await other).toEqual({ value: "x" });
  client.dispose();
  await expect(get).rejects.toMatchObject({ code: "DISCONNECTED" });
  await expect(client.context.get()).rejects.toMatchObject({ code: "DISCONNECTED" });
  expect(frame.removeEventListener).toHaveBeenCalledOnce();
});
it.each(["context", "storage"])(
  "routes concurrent calls in one frame when %s replies first",
  async (first) => {
    const { client, receive, parent, frame } = setup();
    const other = createPluginClient(frame);
    const context = client.context.get();
    const storage = other.storage.get("filter");
    const replies = [
      { id: parent.postMessage.mock.calls[0]![0].id, result: { roomId: "general" } },
      { id: parent.postMessage.mock.calls[1]![0].id, result: { value: "open" } },
    ];
    if (first === "storage") replies.reverse();
    for (const reply of replies) receive({ kind: "result", ...reply });
    await expect(Promise.all([context, storage])).resolves.toEqual([
      { roomId: "general" },
      { value: "open" },
    ]);
    client.dispose();
    other.dispose();
  },
);
it("ignores late replies to a disposed client after recreating it in the same frame", async () => {
  const { client, receive, parent, frame } = setup();
  const pending = client.context.get();
  client.dispose();
  await expect(pending).rejects.toMatchObject({ code: "DISCONNECTED" });
  const replacement = createPluginClient(frame);
  const current = replacement.storage.get("filter");
  receive({
    kind: "result",
    id: parent.postMessage.mock.calls[0]![0].id,
    result: { roomId: "old" },
  });
  receive({
    kind: "result",
    id: parent.postMessage.mock.calls[1]![0].id,
    result: { value: "new" },
  });
  await expect(current).resolves.toEqual({ value: "new" });
  replacement.dispose();
});
it("unsubscribes and removes listeners after a failed subscription", async () => {
  const { client, receive } = setup();
  const listener = vi.fn();
  const event = { kind: "event", event: "plugin.records.changed", data: { type: "resync" } };
  const denied = client.events.subscribe(listener);
  receive({ kind: "error", id: 1, code: "PERMISSION_DENIED" });
  await expect(denied).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  receive(event);
  expect(listener).not.toHaveBeenCalled();
  const subscription = client.events.subscribe(listener);
  receive({ kind: "result", id: 2 });
  const off = await subscription;
  receive(event);
  off();
  receive(event);
  expect(listener.mock.calls).toEqual([[event.data]]);
  client.dispose();
});
