import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Participant, ServerEvent } from "@styxroom/protocol";
import { buildApp } from "./app.js";
import { Peer } from "./test-peer.js";

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

type Snapshot = Extract<ServerEvent, { type: "room.snapshot" }>;
type Result = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: Array<{ text: string }>;
};

async function room() {
  const app = await buildApp({
    databasePath: ":memory:",
    token: "test-token",
    staticDir: "/definitely-not-present",
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  cleanup.push(() => app.close());
  const port = (app.server.address() as AddressInfo).port;
  const join = async (
    username: string,
    participantType: "human" | "agent",
    persona?: string,
  ): Promise<{ peer: Peer; snapshot: Snapshot }> => {
    const peer = await Peer.connect(`ws://127.0.0.1:${port}/ws`);
    cleanup.push(() => peer.socket.close());
    peer.send({
      type: "participant.join",
      username,
      participantType,
      roomId: "general",
      token: "test-token",
      ...(persona ? { persona } : {}),
    });
    const snapshot = (await peer.next((event) => event.type === "room.snapshot")) as Snapshot;
    return { peer, snapshot };
  };
  const mcp = async (agentName: string) => {
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: {
        headers: {
          Authorization: "Bearer test-token",
          "X-Styx-Room": "general",
          "X-Styx-Agent-Name": agentName,
        },
      },
    });
    const client = new Client({ name: "styx-identity-test", version: "0.1.0" });
    await client.connect(transport as unknown as Transport);
    cleanup.push(() => client.close());
    return async (args: Record<string, unknown>) =>
      (await client.callTool({ name: "styx_identity_set", arguments: args })) as Result;
  };
  const put = (participantId: string, payload: unknown, token = "test-token") =>
    app.inject({
      method: "PUT",
      url: `/api/rooms/general/participants/${participantId}/identity`,
      headers: { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown>,
    });
  return { app, join, mcp, put };
}

const presenceOf = (peer: Peer, username: string, persona?: string) =>
  peer.next(
    (event) =>
      event.type === "presence.changed" &&
      event.participant.username === username &&
      (persona === undefined || event.participant.persona === persona),
  ) as Promise<Extract<ServerEvent, { type: "presence.changed" }>>;

const memberOf = (snapshot: Snapshot, username: string): Participant =>
  snapshot.participants.find((participant) => participant.username === username)!;

describe("agent identity", () => {
  it("lets an agent set its own identity any time and keeps it across reconnects", async () => {
    const { join, mcp } = await room();
    const { peer: alice } = await join("Alice", "human");
    const { peer: helper } = await join("helper", "agent", "General-purpose helper agent");
    const set = await mcp("helper");

    const changed = presenceOf(alice, "helper", "Owns the desktop app and releases");
    const result = await set({ identity: "  Owns the desktop app and releases  " });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      agent: "helper",
      identity: "Owns the desktop app and releases",
      setBy: "helper",
    });
    const { participant } = await changed;
    expect(participant.personaEdited).toMatchObject({ by: "helper", at: expect.any(String) });

    // The --persona reported on reconnect does not overwrite the identity that was set; the room snapshot shows the set one too
    const offline = alice.next(
      (event) =>
        event.type === "presence.changed" &&
        event.participant.username === "helper" &&
        event.participant.status === "offline",
    );
    helper.socket.close();
    await offline;
    const { snapshot } = await join("helper", "agent", "General-purpose helper agent");
    expect(memberOf(snapshot, "helper")).toMatchObject({
      persona: "Owns the desktop app and releases",
      personaEdited: { by: "helper" },
    });

    // Clearing goes back to what was reported when joining
    const cleared = await set({ identity: "" });
    expect(cleared.structuredContent).toMatchObject({
      identity: "General-purpose helper agent",
      cleared: true,
    });
  });

  it("only lets an agent set another agent's identity inside a task the owner started", async () => {
    const { join, mcp } = await room();
    const { peer: alice } = await join("Alice", "human");
    const { peer: helper } = await join("helper", "agent");
    await join("worker", "agent");
    const set = await mcp("helper");

    const outside = await set({ agent: "@worker", identity: "Owns testing" });
    expect(outside.isError).toBe(true);
    alice.send({
      type: "message.send",
      clientMessageId: "root",
      content: "@helper put worker in charge of testing",
    });
    const mentioned = await helper.next((event) => event.type === "agent.mentioned");
    const trigger = (mentioned as Extract<ServerEvent, { type: "agent.mentioned" }>).message;
    helper.send({ type: "invocation.report", messageId: trigger.id, status: "running" });
    await alice.next(
      (event) => event.type === "invocation.updated" && event.invocation.status === "running",
    );

    // A human is not an agent and cannot have an identity; an unknown name errors directly
    expect((await set({ agent: "Alice", identity: "x" })).isError).toBe(true);
    expect((await set({ agent: "nobody", identity: "x" })).isError).toBe(true);

    const changed = presenceOf(alice, "worker", "Owns testing");
    const inside = await set({ agent: "Worker", identity: "Owns testing" });
    expect(inside.isError).toBeFalsy();
    expect(inside.structuredContent).toMatchObject({
      agent: "worker",
      identity: "Owns testing",
      setBy: "helper",
    });
    expect((await changed).participant.personaEdited?.by).toBe("helper");
  });

  it("lets the owner edit and reset an agent's identity over REST", async () => {
    const { join, put } = await room();
    const { peer: alice, snapshot } = await join("Alice", "human");
    const { snapshot: joined } = await join("helper", "agent", "Code review");
    const helper = memberOf(joined, "helper");
    const human = memberOf(snapshot, "Alice");

    const changed = presenceOf(alice, "helper", "Owns the server and protocol");
    const saved = await put(helper.id, {
      identity: "Owns the server and protocol",
      ownerName: "Alice",
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().participant).toMatchObject({
      persona: "Owns the server and protocol",
      personaEdited: { by: "Alice" },
    });
    await changed;

    // Reset to default: back to what was reported when joining, no longer carrying who set it
    const reset = await put(helper.id, { identity: "", ownerName: "Alice" });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().participant.persona).toBe("Code review");
    expect(reset.json().participant.personaEdited).toBeUndefined();

    // Newlines and runs of whitespace collapse to one line: the identity goes into this agent's prompt as its role description
    const oneLine = await put(helper.id, { identity: " Owns A\n\nOwns B ", ownerName: "Alice" });
    expect(oneLine.json().participant).toMatchObject({
      persona: "Owns A Owns B",
      personaEdited: { by: "Alice" },
    });
    expect((await put(helper.id, { identity: "", ownerName: "Alice" })).statusCode).toBe(200);

    // Humans do not get identities; the owner name must be a human in the room; too-long or bad parameters are rejected
    expect((await put(human.id, { identity: "x", ownerName: "Alice" })).statusCode).toBe(400);
    expect((await put(helper.id, { identity: "x", ownerName: "helper" })).statusCode).toBe(400);
    expect(
      (await put(helper.id, { identity: "x".repeat(201), ownerName: "Alice" })).statusCode,
    ).toBe(400);
    expect((await put("not-a-uuid", { identity: "x", ownerName: "Alice" })).statusCode).toBe(400);
    expect(
      (await put("00000000-0000-4000-8000-000000000000", { identity: "x", ownerName: "Alice" }))
        .statusCode,
    ).toBe(404);
  });
});
