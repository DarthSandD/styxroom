import type { PluginDataCall, PluginRecordsChanged, PluginResult } from "@styxroom/protocol";
import { createClientMessageId } from "./client-id";

type SocketRef = { readonly current: WebSocket | undefined };
type Change = PluginRecordsChanged | { type: "resync" };
type Reply = (event: PluginResult) => void;
const channels = new WeakMap<SocketRef, PluginChannel>();

/** One channel per room connection, including when the socket is replaced on reconnect. */
export function pluginChannel(ref: SocketRef) {
  let channel = channels.get(ref);
  if (!channel) {
    channel = new PluginChannel(ref);
    channels.set(ref, channel);
  }
  return channel;
}

export class PluginChannel {
  private pending = new Map<string, Reply>();
  private watchers = new Set<(event: Change) => void>();
  private joined?: string;
  constructor(private ref: SocketRef) {}
  attach(roomId: string) {
    this.disconnect();
    this.joined = roomId;
    for (const fn of this.watchers) fn({ type: "resync" });
  }
  disconnect() {
    for (const [requestId, reply] of this.pending)
      reply({
        roomId: this.joined ?? "",
        requestId,
        type: "plugin.result",
        error: { code: "DISCONNECTED", message: "Connection lost" },
      });
    this.joined = undefined;
  }
  receive(event: PluginRecordsChanged | PluginResult) {
    if (event.roomId !== this.joined) return;
    if (event.type === "plugin.result") this.pending.get(event.requestId)?.(event);
    else for (const fn of this.watchers) fn(event);
  }
  watch(roomId: string, pluginId: string, listener: (event: Change) => void) {
    const onEvent = (event: Change) => {
      if (this.joined === roomId && (event.type === "resync" || event.pluginId === pluginId))
        listener(event);
    };
    this.watchers.add(onEvent);
    return () => {
      this.watchers.delete(onEvent);
    };
  }
  call(roomId: string, pluginId: string, call: PluginDataCall): Promise<unknown> {
    const socket = this.ref.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.joined !== roomId)
      return Promise.reject({ code: "DISCONNECTED", message: "Room is offline" });
    if (this.pending.size >= 32)
      return Promise.reject({ code: "LIMIT_EXCEEDED", message: "Too many requests" });
    const requestId = createClientMessageId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject({ code: "DISCONNECTED", message: "Request timed out" });
      }, 12000);
      this.pending.set(requestId, (event) => {
        this.pending.delete(requestId);
        clearTimeout(timer);
        if (event.error) reject(event.error);
        else resolve(event.result);
      });
      try {
        socket.send(
          JSON.stringify({
            type: "plugin.call",
            requestId,
            roomId,
            pluginId,
            method: call.method,
            params: call.params,
          }),
        );
      } catch {
        this.pending.delete(requestId);
        clearTimeout(timer);
        reject({ code: "DISCONNECTED", message: "Could not send request" });
      }
    });
  }
}
