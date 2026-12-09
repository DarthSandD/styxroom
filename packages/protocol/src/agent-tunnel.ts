import { z } from "zod";
import { serverTextSchema } from "./server-text.js";

/**
 * Remote agents (Settings -> This computer -> Remote agents).
 *
 * When Styx runs on a machine with no public address, agents on public machines cannot
 * connect in; instead Styx dials out to them: the remote machine runs
 * `styx join --listen PORT`, prints a connection string (address, certificate fingerprint,
 * one-time pairing code), the owner pastes it into the web UI and picks a room, and Styx
 * connects and forwards that machine's agent requests over this one long-lived connection.
 * In the room the agent is like one brought in by a guest: it only enters this one room,
 * it is not the local owner, and it cannot reach this machine's management endpoints.
 *
 * state (this Styx -> remote connection):
 * - connecting: connecting (just added, or Styx just started)
 * - connected: connected
 * - retrying: dropped; retries at nextRetryAt (remote restarted, network dropped, machine just woke)
 * - unauthorized: the remote no longer accepts this Styx (it unpaired, or moved to another
 *   machine); generate a new connection string there and add it again
 * - replaced: the same pairing connected from somewhere else (this data was copied to another
 *   machine); this side stops connecting
 * - disabled: the owner clicked Disconnect; it will not connect on its own
 */
export const agentTunnelStateSchema = z.enum([
  "connecting",
  "connected",
  "retrying",
  "unauthorized",
  "replaced",
  "disabled",
]);
export type AgentTunnelState = z.infer<typeof agentTunnelStateSchema>;

/** Remote agent process: waiting = waiting for a room, starting = starting up, running = running, restarting = exited and restarting, stopped = stopped */
export const agentTunnelBridgeStateSchema = z.enum([
  "waiting",
  "starting",
  "running",
  "restarting",
  "stopped",
]);
export type AgentTunnelBridgeState = z.infer<typeof agentTunnelBridgeStateSchema>;

export const agentTunnelSchema = z.object({
  id: z.string(),
  /** Remote address, host:port */
  address: z.string(),
  /** Name in the room */
  name: z.string(),
  /** Runtime, access level, model, styxroom version and machine name reported by the remote; null before the first connection */
  provider: z.string().nullable(),
  access: z.string().nullable(),
  model: z.string().nullable(),
  version: z.string().nullable(),
  remoteHost: z.string().nullable(),
  /** Room it joined; null after the owner removes it from the room or the room is deleted, so another can be picked */
  roomId: z.string().nullable(),
  state: agentTunnelStateSchema,
  /** Remote agent process state while connected; null when not connected */
  bridge: z
    .object({
      state: agentTunnelBridgeStateSchema,
      error: z.string().optional(),
    })
    .nullable(),
  /** Why the last connection failed or was dropped (Chinese); lastErrorText is the structured version, which the web UI shows in the interface language */
  lastError: z.string().nullable(),
  lastErrorText: serverTextSchema.optional(),
  connectedAt: z.string().nullable(),
  lastConnectedAt: z.string().nullable(),
  nextRetryAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AgentTunnel = z.infer<typeof agentTunnelSchema>;

const roomIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(64);
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[\p{L}\p{N}_.-]+$/u);

export const createAgentTunnelRequestSchema = z.object({
  /** Connection string printed by the remote: styxroom-agent://... */
  connection: z.string().trim().min(1).max(2048),
  roomId: roomIdSchema,
  /** Name in the room; omitted means use the remote's name */
  name: nameSchema.optional(),
});
export type CreateAgentTunnelRequest = z.infer<typeof createAgentTunnelRequestSchema>;

export const updateAgentTunnelRequestSchema = z
  .object({
    /** Move to another room (it leaves the current room) */
    roomId: roomIdSchema.optional(),
    /** false: disconnect and stop auto-connecting; true: reconnect */
    enabled: z.boolean().optional(),
  })
  .refine((value) => value.roomId !== undefined || value.enabled !== undefined);
export type UpdateAgentTunnelRequest = z.infer<typeof updateAgentTunnelRequestSchema>;

export type AgentTunnelListResponse = { tunnels: AgentTunnel[] };
export type AgentTunnelResponse = { tunnel: AgentTunnel };
