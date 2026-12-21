import type {
  PluginContext,
  PluginErrorCode,
  PluginHostMessage,
  PluginMethod,
  PluginRequest,
} from "./plugin-manifest.js";
import type {
  PluginPage,
  PluginRead,
  PluginRecord,
  PluginRecordsChanged,
  PluginWrite,
} from "./plugin-resources.js";

export type PluginMember = {
  id: string;
  name: string;
  type: "human" | "agent";
  online: boolean;
  status: "online" | "busy" | "offline";
};
export type PluginChange = PluginRecordsChanged | { type: "resync" };
type HostEvents = {
  context: PluginContext;
  command: { name: string; args: string };
  "plugin.records.changed": PluginChange;
};
export class PluginClientError extends Error {
  constructor(
    readonly code: PluginErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// Every client in a frame receives the same replies, including late ones after disposal.
const lastRequestId = new WeakMap<Window, number>();

/** No dependency on the host's DOM, storage, network or runtime libraries. */
export function createPluginClient(frame: Window = window) {
  const pending = new Map<
    number,
    (response: Extract<PluginHostMessage, { kind: "result" | "error" }>) => void
  >();
  const listeners = new Set<(event: Extract<PluginHostMessage, { kind: "event" }>) => void>();
  let disposed = false;
  const handle = (event: MessageEvent) => {
    if (event.source !== frame.parent) return;
    const response = event.data as PluginHostMessage;
    if (response?.styxroom !== 1) return;
    if (response.kind === "event") {
      for (const listener of listeners) listener(response);
    } else if (response.kind === "result" || response.kind === "error")
      pending.get(response.id)?.(response);
  };
  frame.addEventListener("message", handle);
  function request<T>(method: PluginMethod, params?: unknown) {
    return new Promise<T>((resolve, reject) => {
      if (disposed || frame.parent === frame)
        return reject(new PluginClientError("DISCONNECTED", "Plugin host unavailable"));
      const id = (lastRequestId.get(frame) ?? 0) + 1;
      lastRequestId.set(frame, id);
      const timer = frame.setTimeout(() => {
        pending.delete(id);
        reject(new PluginClientError("DISCONNECTED", "Plugin request timed out"));
      }, 15000);
      pending.set(id, (reply) => {
        frame.clearTimeout(timer);
        pending.delete(id);
        if (reply.kind === "error") reject(new PluginClientError(reply.code, reply.message));
        else resolve(reply.result as T);
      });
      try {
        frame.parent.postMessage(
          { styxroom: 1, kind: "request", id, method, params } satisfies PluginRequest,
          "*",
        );
      } catch (error) {
        pending.delete(id);
        frame.clearTimeout(timer);
        reject(error);
      }
    });
  }
  function on<K extends keyof HostEvents>(event: K, listener: (payload: HostEvents[K]) => void) {
    const fn = (message: Extract<PluginHostMessage, { kind: "event" }>) => {
      if (message.event === event) listener(message.data as HostEvents[K]);
    };
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }
  return {
    host: {
      has: (method: string) =>
        request<boolean>("host.has", { method }).catch((error) => {
          if (error instanceof PluginClientError && error.code === "UNKNOWN_METHOD") return false;
          throw error;
        }),
    },
    context: { get: () => request<PluginContext>("context.get") },
    room: {
      members: () => request<PluginMember[]>("room.members"),
      messages: (limit = 20) =>
        request<{ seq: number; sender: string; content: string; createdAt: string }[]>(
          "room.messages",
          { limit },
        ),
    },
    composer: { insert: (text: string) => request<{ ok: true }>("composer.insert", { text }) },
    storage: {
      get: (key: string) => request<{ value: string | null }>("storage.get", { key }),
      set: (key: string, value: string) => request<{ ok: true }>("storage.set", { key, value }),
      delete: (key: string) => request<{ ok: true }>("storage.delete", { key }),
    },
    records: {
      list: (query: Omit<PluginRead, "id" | "history">) =>
        request<PluginPage>("records.list", query),
      get: (query: { resource: string; id: string }) =>
        request<{ record: PluginRecord }>("records.get", query),
      history: (query: { resource: string; id: string; cursor?: number; limit?: number }) =>
        request<PluginPage>("records.history", query),
    },
    actions: {
      run: (query: PluginWrite) =>
        request<{ record: PluginRecord; replayed: boolean }>("actions.run", query),
    },
    events: {
      on,
      async subscribe(listener: (change: PluginChange) => void) {
        const off = on("plugin.records.changed", listener);
        try {
          await request("events.subscribe");
          return off;
        } catch (error) {
          off();
          throw error;
        }
      },
    },
    dispose() {
      disposed = true;
      frame.removeEventListener("message", handle);
      listeners.clear();
      for (const [id, reply] of pending)
        reply({
          styxroom: 1,
          kind: "error",
          id,
          code: "DISCONNECTED",
          message: "Client disposed",
        });
    },
  };
}
