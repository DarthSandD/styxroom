import { describe, expect, it } from "vitest";
import { pluginManifestSchema } from "./plugin-manifest.js";
import { pluginDataCallSchema, pluginRoomsSchema } from "./plugin-resources.js";

const resource = {
  name: "bugs",
  fields: [
    { name: "state", type: "enum", values: ["open", "closed"], required: true },
    { name: "title", type: "text", required: true },
  ],
  actions: [
    {
      name: "add",
      operation: "create",
      fields: ["title"],
      transition: { field: "state", to: "open" },
    },
  ],
};
const base = {
  apiVersion: 2,
  id: "qa-board",
  name: "QA",
  version: "1.0.0",
  engines: { styxroom: "*" },
  permissions: ["records:read", "records:write"],
};
const parse = (override: unknown) =>
  pluginManifestSchema.safeParse({ ...base, contributes: { resources: [override] } }).success;
describe("plugin API v2", () => {
  it("keeps declared resources and side tabs and requires explicit opt-in", () => {
    const contributes = {
      panels: [{ id: "x", entry: "a.html", title: "QA", placement: "side-tab" }],
      resources: [resource],
    };
    const manifest = pluginManifestSchema.parse({ ...base, contributes });
    expect(manifest.contributes).toMatchObject(contributes);
    for (const bad of [
      { apiVersion: 1 },
      { apiVersion: 3 },
      { permissions: ["records:read"] },
      { permissions: ["records:write"] },
      { contributes: { ...contributes, unknown: true } },
    ])
      expect(pluginManifestSchema.safeParse({ ...base, contributes, ...bad }).success).toBe(false);
  });
  it.each([
    { actions: [...resource.actions, { name: "edit", operation: "update", fields: ["state"] }] },
    { actions: [{ name: "add", operation: "create", fields: [] }] },
    {
      actions: [
        {
          name: "bad",
          operation: "update",
          transition: { field: "state", from: ["other"], to: "open" },
        },
      ],
    },
    { actions: [{ name: "bad", operation: "update", fields: ["missing"] }] },
    { actions: [{ name: "del", operation: "delete", fields: ["title"] }] },
    { actions: [...resource.actions, ...resource.actions] },
    { fields: [...resource.fields, { name: "title", type: "integer" }] },
    { fields: [...resource.fields, { name: "other", type: "refs", resource: "nonexistent" }] },
    { fields: [...resource.fields, { name: "constructor", type: "text" }] },
    { fields: [...resource.fields, { name: "assignee", type: "member" }] },
    { script: "unrecognized" },
  ])("rejects invalid declarations %#", (patch) =>
    expect(parse({ ...resource, ...patch })).toBe(false),
  );
  it("rejects invalid scopes and malformed requests", () => {
    const scope = {
      roomId: "room",
      createdAt: new Date().toISOString(),
      owner: ["read"],
      guest: [],
      agent: [],
      guestAgent: [],
      pin: false,
    };
    expect(pluginRoomsSchema.safeParse([scope, scope]).success).toBe(false);
    expect(pluginRoomsSchema.safeParse([{ ...scope, guest: ["delete"] }]).success).toBe(false);
    for (const params of [
      { resource: "bugs", actor: "bot" },
      { resource: "bugs", limit: 51 },
      { resource: "bugs", cursor: -1 },
      { resource: "bugs", filter: { title: [] } },
    ])
      expect(pluginDataCallSchema.safeParse({ method: "records.list", params }).success).toBe(
        false,
      );
  });
});
