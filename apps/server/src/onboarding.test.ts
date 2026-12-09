import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { StyxDatabase } from "./database.js";
import { Onboarding } from "./onboarding.js";

let dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "styx-onboarding-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe("Onboarding: the first-use guide is remembered by Styx", () => {
  function fresh(database: StyxDatabase, hasImConnections = false) {
    return new Onboarding({ database, hasImConnections: () => hasImConnections });
  }

  it("a brand-new Styx has not done it; once the owner dismisses it, it is remembered", () => {
    const database = new StyxDatabase(":memory:");
    const onboarding = fresh(database);
    expect(onboarding.state()).toBe("pending");
    expect(onboarding.finish()).toBe("done");
    expect(onboarding.state()).toBe("done");
    // Clicking again is harmless
    expect(onboarding.finish()).toBe("done");
    expect(database.getSetting("onboarding")).toBe("done");
    database.close();
  });

  it("a Styx that has had an agent counts as done: an agent member in a room, or a local agent configured or removed, all count", () => {
    const database = new StyxDatabase(":memory:");
    database.upsertParticipant({ roomId: "general", username: "Alice", type: "human" });
    expect(fresh(database).state()).toBe("pending");

    // An agent that joined from a remote machine: a record in any room counts
    database.upsertParticipant({ roomId: "frontend", username: "Claude", type: "agent" });
    expect(fresh(database).state()).toBe("done");
    database.close();

    // Only ever configured a local agent, never joined a room
    const configured = new StyxDatabase(":memory:");
    const agent = configured.createLocalAgent({
      provider: "claude",
      name: "Bee",
      access: "full",
      cwd: null,
      model: null,
    });
    expect(fresh(configured).state()).toBe("done");
    // Configured then removed: still counts as in use
    configured.deleteLocalAgent(agent.id);
    expect(configured.listLocalAgents()).toEqual([]);
    expect(fresh(configured).state()).toBe("done");
    configured.close();
  });

  it('a Styx with a Feishu / WeChat connection counts as done; once the owner dismisses the guide it is stored in the DB, not inferred from "already in use"', () => {
    const database = new StyxDatabase(":memory:");
    database.upsertParticipant({ roomId: "general", username: "Alice", type: "human" });
    expect(fresh(database, true).state()).toBe("done");
    // With no connections and no agents, dismissing it once counts as done
    const onboarding = fresh(database, false);
    expect(onboarding.state()).toBe("pending");
    onboarding.finish();
    expect(onboarding.state()).toBe("done");
    database.close();
  });
});

describe("onboarding in /api/meta and PUT /api/onboarding", () => {
  const OWNER = { authorization: "Bearer test-token" };

  it("owner: a new Styx is pending, done after dismissing the guide, and still done after restart", async () => {
    const databasePath = path.join(tempDir(), "styx.sqlite");
    const build = () =>
      buildApp({ databasePath, token: "test-token", staticDir: "/definitely-not-present" });

    const app = await build();
    const meta = () => app.inject({ method: "GET", url: "/api/meta", headers: OWNER });
    expect((await meta()).json().onboarding).toBe("pending");

    const put = () =>
      app.inject({
        method: "PUT",
        url: "/api/onboarding",
        headers: OWNER,
        payload: { state: "done" },
      });
    const first = await put();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ onboarding: "done" });
    expect((await meta()).json().onboarding).toBe("done");
    // Sending it twice is harmless
    expect((await put()).statusCode).toBe(200);
    await app.close();

    // Restart: it is stored in the DB, not in memory
    const again = await build();
    try {
      expect(
        (await again.inject({ method: "GET", url: "/api/meta", headers: OWNER })).json().onboarding,
      ).toBe("done");
    } finally {
      await again.close();
    }
  });

  it("a non-owner can neither read nor change it", async () => {
    const app = await buildApp({
      databasePath: ":memory:",
      token: "test-token",
      staticDir: "/definitely-not-present",
    });
    try {
      // Remote and not signed in: no such field (like joinToken and agentCommand, owner only)
      const visitor = await app.inject({
        method: "GET",
        url: "/api/meta",
        remoteAddress: "203.0.113.25",
      });
      expect(visitor.json()).not.toHaveProperty("onboarding");

      // No credentials: 401; a made-up token: 401 too
      const anonymous = await app.inject({
        method: "PUT",
        url: "/api/onboarding",
        remoteAddress: "203.0.113.25",
        payload: { state: "done" },
      });
      expect(anonymous.statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/onboarding",
            headers: { authorization: "Bearer not-a-token" },
            payload: { state: "done" },
          })
        ).statusCode,
      ).toBe(401);

      // A guest who came in on an invite: can enter the room, but cannot dismiss the guide for the owner
      const invite = await app.inject({
        method: "POST",
        url: "/api/rooms/general/invites",
        headers: OWNER,
        payload: { expiresInMinutes: 60 },
      });
      const redeemed = await app.inject({
        method: "POST",
        url: "/api/invites/redeem",
        payload: { token: invite.json().token, username: "alice" },
      });
      const guest = { authorization: `Bearer ${redeemed.json().token as string}` };
      const guestPut = await app.inject({
        method: "PUT",
        url: "/api/onboarding",
        headers: guest,
        payload: { state: "done" },
      });
      expect(guestPut.statusCode).toBe(403);
      expect(guestPut.json().code).toBe("OWNER_ONLY");
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/meta",
            headers: guest,
            remoteAddress: "203.0.113.25",
          })
        ).json(),
      ).not.toHaveProperty("onboarding");
      // After the guest tried, the owner's side is still pending
      expect(
        (await app.inject({ method: "GET", url: "/api/meta", headers: OWNER })).json().onboarding,
      ).toBe("pending");
    } finally {
      await app.close();
    }
  });

  it("only accepts state: done; anything else is 400 and is not recorded", async () => {
    const app = await buildApp({
      databasePath: ":memory:",
      token: "test-token",
      staticDir: "/definitely-not-present",
    });
    try {
      for (const payload of [{ state: "pending" }, {}, { state: true }]) {
        const response = await app.inject({
          method: "PUT",
          url: "/api/onboarding",
          headers: OWNER,
          payload,
        });
        expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      }
      expect(
        (await app.inject({ method: "GET", url: "/api/meta", headers: OWNER })).json().onboarding,
      ).toBe("pending");
    } finally {
      await app.close();
    }
  });

  it("a Styx already in use (agents already in the DB): the guide must not pop up even though the owner never clicked skip", async () => {
    const databasePath = path.join(tempDir(), "styx.sqlite");
    const seed = new StyxDatabase(databasePath);
    seed.upsertParticipant({ roomId: "general", username: "Alice", type: "human" });
    seed.upsertParticipant({ roomId: "general", username: "Claude", type: "agent" });
    seed.close();

    const app = await buildApp({
      databasePath,
      token: "test-token",
      staticDir: "/definitely-not-present",
    });
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/meta", headers: OWNER })).json().onboarding,
      ).toBe("done");
    } finally {
      await app.close();
    }
    // No flag was written; it is only inferred from "already in use": nothing extra is recorded in the DB
    const check = new StyxDatabase(databasePath);
    expect(check.getSetting("onboarding")).toBeUndefined();
    check.close();
  });
});
