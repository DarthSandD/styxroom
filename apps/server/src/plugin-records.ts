import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  pluginDataCallSchema,
  pluginMethodPermissions,
  type Participant,
  type PluginData,
  type PluginErrorCode,
  type PluginField,
  type PluginGroup,
  type PluginManifest,
  type PluginPage,
  type PluginRead,
  type PluginRecord,
  type PluginRecordsChanged,
  type PluginResource,
  type PluginWrite,
} from "@styxroom/protocol";
import { PluginRegistry, PluginError } from "./plugins.js";
import { ToolInputError } from "./tool-input-error.js";

export type PluginActor = {
  member: Participant;
  group: PluginGroup;
  // 访客被移出后同名再加入是另一位访客，不继承之前的私有数据和重试结果。
  identity: string;
  readOnly?: boolean;
};
export class PluginDataError extends ToolInputError {
  constructor(
    readonly code: PluginErrorCode,
    message: string,
  ) {
    super(message);
  }
}
function fail(code: PluginErrorCode, message: string): never {
  throw new PluginDataError(code, message);
}
function denied(): never {
  return fail("PERMISSION_DENIED", "Plugin or action not available in this room");
}
type Row = { seq: number; body: string };
const decode = (row: Row) => JSON.parse(row.body) as PluginRecord;
type Scope = { room: string; plugin: string; resource: string };
const whereScope = "room=@room AND plugin=@plugin AND resource=@resource";

function validValue(f: PluginField, value: PluginData[string]): boolean {
  if (value === null) return !f.required;
  switch (f.type) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number";
    case "text":
      return (
        typeof value === "string" && value.length <= f.maxLength && (!f.required || !!value.trim())
      );
    case "enum":
      return typeof value === "string" && f.values.includes(value);
    case "member":
      return typeof value === "string";
    case "refs":
      return Array.isArray(value) && (!f.required || value.length > 0);
  }
}

/** Only accept additive optional fields on a resource that already contains records.
 * Removed fields could still be exposed through history. Do not guess how to migrate them. */
export function checkPluginSchema(
  db: Database.Database,
  manifest: PluginManifest,
  rooms: string[],
) {
  const query = db.prepare("SELECT resource,fields FROM plugin_schemas WHERE room=? AND plugin=?");
  for (const room of rooms) {
    const rows = query.all(room, manifest.id) as { resource: string; fields: string }[];
    for (const row of rows) {
      const before = JSON.parse(row.fields) as PluginField[];
      const after = manifest.contributes.resources.find((r) => r.name === row.resource)?.fields;
      if (
        !after ||
        before.some(
          (f) => JSON.stringify(f) !== JSON.stringify(after.find((next) => next.name === f.name)),
        ) ||
        after.some((f) => f.required && !before.some((prev) => prev.name === f.name))
      ) {
        throw new PluginError(
          "PLUGIN_INVALID",
          `#${room} · ${row.resource} 已有数据，只能新增选填字段，请恢复原字段或使用新的插件 ID。`,
        );
      }
    }
  }
}

/** A single execution path for MCP and the sandbox. No arbitrary queries or plug-in code. */
export class PluginRecords {
  constructor(
    private readonly db: Database.Database,
    private readonly registry: PluginRegistry,
    private readonly isMember: (room: string, id: string) => boolean,
    private readonly changed: (event: PluginRecordsChanged) => void,
  ) {
    db.exec(`
  CREATE TABLE IF NOT EXISTS plugin_revisions (
   seq INTEGER PRIMARY KEY AUTOINCREMENT,
   room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   plugin TEXT NOT NULL, resource TEXT NOT NULL, id TEXT NOT NULL, current INTEGER NOT NULL,
   actor TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL,
   UNIQUE(room,plugin,actor,request)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS plugin_current ON plugin_revisions(room,plugin,resource,id) WHERE current=1;
  CREATE INDEX IF NOT EXISTS plugin_page ON plugin_revisions(room,plugin,resource,current,seq);
  CREATE INDEX IF NOT EXISTS plugin_history ON plugin_revisions(room,plugin,resource,id,seq);
  CREATE TABLE IF NOT EXISTS plugin_schemas (
   room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   plugin TEXT NOT NULL,resource TEXT NOT NULL,fields TEXT NOT NULL,PRIMARY KEY(room,plugin,resource)
  );
  CREATE TABLE IF NOT EXISTS plugin_preferences (
   room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   plugin TEXT NOT NULL,actor TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,
   PRIMARY KEY(room,plugin,actor,key)
  )`);
  }

  list(actor: PluginActor) {
    return this.registry
      .accessible(actor.group, actor.member.roomId)
      .filter(({ manifest }) => manifest.contributes.resources.length)
      .map(({ manifest, operations }) => ({
        pluginId: manifest.id,
        name: manifest.name,
        version: manifest.version,
        resources: manifest.contributes.resources.map((r) => ({
          ...r,
          actions: r.actions.filter((a) => !actor.readOnly && operations.includes(a.operation)),
        })),
      }));
  }

  call(actor: PluginActor, plugin: string, method: string, params: unknown) {
    const room = actor.member.roomId;
    const parsed = pluginDataCallSchema.safeParse({ method, params });
    if (!parsed.success) return fail("BAD_PARAMS", "Invalid plugin request");
    const call = parsed.data;
    const grant = this.registry
      .accessible(actor.group, room)
      .find((item) => item.manifest.id === plugin);
    if (!grant || !grant.manifest.permissions.includes(pluginMethodPermissions[call.method]))
      return denied();
    if (
      call.method === "storage.get" ||
      call.method === "storage.set" ||
      call.method === "storage.delete"
    ) {
      if (actor.member.type !== "human") return denied();
      const key = [room, plugin, actor.identity, call.params.key];
      if (call.method === "storage.get") {
        const row = this.db
          .prepare(
            "SELECT value FROM plugin_preferences WHERE room=? AND plugin=? AND actor=? AND key=?",
          )
          .pluck()
          .get(...key);
        return { value: row ?? null };
      }
      if (call.method === "storage.delete")
        this.db
          .prepare("DELETE FROM plugin_preferences WHERE room=? AND plugin=? AND actor=? AND key=?")
          .run(...key);
      else {
        const count = this.db
          .prepare(
            "SELECT count(*) FROM plugin_preferences WHERE room=? AND plugin=? AND actor=? AND key<>?",
          )
          .pluck()
          .get(...key);
        if (Number(count) >= 64) return fail("LIMIT_EXCEEDED", "Private storage full");
        this.db
          .prepare("INSERT OR REPLACE INTO plugin_preferences VALUES(?,?,?,?,?)")
          .run(...key, call.params.value);
      }
      return { ok: true };
    }
    const resource = grant.manifest.contributes.resources.find(
      (r) => r.name === call.params.resource,
    );
    if (!resource) return denied();
    const scope = { room, plugin, resource: resource.name };
    switch (call.method) {
      case "records.get":
        return { record: this.current(scope, call.params.id) };
      case "records.list":
      case "records.history":
        return this.page(scope, resource, call.params);
      case "actions.run": {
        const request = call.params;
        const action = resource.actions.find((a) => a.name === request.action);
        if (!action || actor.readOnly || !grant.operations.includes(action.operation))
          return denied();
        const response = this.db
          .transaction(() => this.write(scope, actor, resource, action, request))
          .immediate();
        if (!response.replayed) {
          const { id, version, operation } = response.record;
          this.changed({
            type: "plugin.records.changed",
            roomId: room,
            pluginId: plugin,
            resource: resource.name,
            id,
            version,
            operation,
          });
        }
        return response;
      }
    }
  }

  private current(scope: Scope, id: string) {
    const row = this.db
      .prepare(`SELECT body FROM plugin_revisions WHERE ${whereScope} AND id=@id AND current=1`)
      .get({ ...scope, id }) as Row | undefined;
    if (!row) return fail("NOT_FOUND", "Record not found");
    return decode(row);
  }
  private page(scope: Scope, resource: PluginResource, query: PluginRead): PluginPage {
    // Cursor is the last returned revision. Filters and JSON paths are bound parameters.
    const limit = query.limit ?? 25;
    const bindings: Record<string, string | number | null> = { ...scope, limit: limit + 1 };
    let where = whereScope;
    if (query.id) {
      where += " AND id=@id";
      bindings.id = query.id;
    } else where += " AND current=1";
    if (query.cursor) {
      where += " AND seq<@cursor";
      bindings.cursor = query.cursor;
    }
    for (const [i, [key, value]] of Object.entries(query.filter ?? {}).entries()) {
      const field = resource.fields.find((f) => f.name === key);
      if (!field || i >= 8) return fail("BAD_PARAMS", "Unknown field or too many filters");
      bindings["path" + i] = "$.data." + key;
      bindings["val" + i] = typeof value === "boolean" ? Number(value) : value;
      if (field.type === "refs" && value !== null) {
        if (typeof value !== "string") return fail("BAD_PARAMS", "Filter by reference ID");
        where += ` AND EXISTS(SELECT 1 FROM json_each(body,@path${i}) WHERE value=@val${i})`;
      } else {
        if (!validValue(field, value)) return fail("BAD_PARAMS", "Invalid filter value");
        where += ` AND json_extract(body,@path${i}) IS @val${i}`;
      }
    }
    const rows = this.db
      .prepare(
        `SELECT seq,body FROM plugin_revisions WHERE ${where} ORDER BY seq DESC LIMIT @limit`,
      )
      .all(bindings) as Row[];
    return {
      records: rows.slice(0, limit).map(decode),
      nextCursor: rows.length > limit ? rows[limit - 1]!.seq : null,
    };
  }
  private write(
    scope: Scope,
    actor: PluginActor,
    resource: PluginResource,
    action: PluginResource["actions"][number],
    request: PluginWrite & { input: PluginData },
  ) {
    const { id, expectedVersion, input, note, clientMessageId } = request;
    const operation = action.operation;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          ...request,
          input: Object.entries(input).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        }),
      )
      .digest("hex");
    const previous = this.db
      .prepare(
        "SELECT body,fingerprint FROM plugin_revisions WHERE room=? AND plugin=? AND actor=? AND request=?",
      )
      .get(scope.room, scope.plugin, actor.identity, clientMessageId) as
      (Row & { fingerprint: string }) | undefined;
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        return fail("CONFLICT", "Request ID was already used with different parameters");
      return { record: decode(previous), replayed: true };
    }
    if (
      operation === "create"
        ? !!id || expectedVersion !== undefined
        : !id || expectedVersion === undefined
    )
      return fail("BAD_PARAMS", "Only updates and deletes require id and expectedVersion");
    const before = id ? this.current(scope, id) : undefined;
    if (before && expectedVersion !== before.version)
      return fail("CONFLICT", "Version conflict. Refresh before editing");
    if (action.requireNote && !note) return fail("BAD_PARAMS", "This action requires a note");
    if (Object.keys(input).some((name) => !action.fields.includes(name)))
      return fail("BAD_PARAMS", "Field not allowed for this action");
    const transition = action.transition;
    if (operation === "update" && !transition && !note && !Object.keys(input).length)
      return fail("BAD_PARAMS", "Nothing to update");
    if (transition && before && !transition.from.includes(String(before.data[transition.field])))
      return fail("CONFLICT", "Transition not allowed from current state");
    const data: PluginData = { ...before?.data, ...input };
    if (transition) data[transition.field] = transition.to;
    for (const field of resource.fields) {
      const v = data[field.name] ?? null;
      if (!validValue(field, v)) return fail("BAD_PARAMS", "Invalid field: " + field.name);
      if (!Object.hasOwn(input, field.name) || v === null) continue;
      if (field.type === "member" && !this.isMember(scope.room, String(v)))
        return fail("BAD_PARAMS", "Not a current room member");
      if (field.type === "refs" && Array.isArray(v))
        for (const ref of v) this.current({ ...scope, resource: field.resource }, ref);
    }
    const record: PluginRecord = {
      id: id ?? randomUUID(),
      data,
      version: (before?.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      actor: { id: actor.member.id, name: actor.member.username, group: actor.group },
      action: action.name,
      operation,
      ...(note ? { note } : {}),
    };
    const body = JSON.stringify(record);
    const bytes = Buffer.byteLength(body);
    if (bytes > 16384) return fail("LIMIT_EXCEEDED", "Record exceeds 16 KiB");
    const usage = this.db
      .prepare(
        "SELECT count(*) AS n,coalesce(sum(bytes),0) AS bytes FROM plugin_revisions WHERE room=? AND plugin=?",
      )
      .get(scope.room, scope.plugin) as { n: number; bytes: number };
    if (usage.n >= 20000 || usage.bytes + bytes > 16 * 1024 * 1024)
      return fail("LIMIT_EXCEEDED", "Room plugin history full");
    if (id)
      this.db
        .prepare(
          `UPDATE plugin_revisions SET current=0 WHERE ${whereScope} AND id=@id AND current=1`,
        )
        .run({ ...scope, id });
    this.db
      .prepare("INSERT OR REPLACE INTO plugin_schemas VALUES(?,?,?,?)")
      .run(scope.room, scope.plugin, resource.name, JSON.stringify(resource.fields));
    this.db
      .prepare(
        `INSERT INTO plugin_revisions(room,plugin,resource,id,current,actor,request,fingerprint,body,bytes)
      VALUES(@room,@plugin,@resource,@id,@current,@actor,@request,@fingerprint,@body,@bytes)`,
      )
      .run({
        ...scope,
        id: record.id,
        current: Number(operation !== "delete"),
        actor: actor.identity,
        request: clientMessageId,
        fingerprint,
        body,
        bytes,
      });
    return { record, replayed: false };
  }
}
