/**
 * Remote agents (Settings -> This computer -> Remote agents): list, add, move rooms,
 * disconnect / reconnect, remove. The connection itself is owned by AgentTunnelManager
 * (agent-tunnels.ts); this file only checks the owner and turns results into HTTP responses.
 * Does not depend on the local agent: remote agents can be added while it is off.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  createAgentTunnelRequestSchema,
  serverText,
  updateAgentTunnelRequestSchema,
  type AgentTunnelListResponse,
  type AgentTunnelResponse,
} from "@styxroom/protocol";
import type { AgentTunnelManager } from "./agent-tunnels.js";
import { StyxError } from "./database.js";
import { errorText, styxErrorBody } from "./texts.js";

const STATUS: Record<string, number> = {
  AGENT_TUNNEL_NOT_FOUND: 404,
  ROOM_NOT_FOUND: 404,
  AGENT_TUNNEL_DUPLICATE: 409,
  AGENT_TUNNEL_NAME_TAKEN: 409,
  AGENT_TUNNEL_PAIR_FAILED: 502,
};

export function registerAgentTunnelRoutes(
  app: FastifyInstance,
  options: {
    tunnels: AgentTunnelManager;
    /** Owner (this machine or an owner device); when not, a response was already sent */
    authorize: (request: FastifyRequest, reply: FastifyReply) => unknown;
  },
): void {
  const { tunnels, authorize } = options;

  const failed = (reply: FastifyReply, error: unknown) => {
    if (!(error instanceof StyxError)) throw error;
    return reply.code(STATUS[error.code] ?? 400).send(styxErrorBody(error));
  };
  const invalid = (reply: FastifyReply) =>
    reply.code(400).send({ ...errorText(serverText("error.request.invalid")), code: "INVALID" });

  app.get("/api/local/agent-tunnels", async (request, reply) => {
    if (!authorize(request, reply)) return reply;
    return { tunnels: tunnels.list() } satisfies AgentTunnelListResponse;
  });

  app.post("/api/local/agent-tunnels", async (request, reply) => {
    if (!authorize(request, reply)) return reply;
    const body = createAgentTunnelRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(reply);
    try {
      const tunnel = await tunnels.add(body.data);
      return reply.code(201).send({ tunnel } satisfies AgentTunnelResponse);
    } catch (error) {
      return failed(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/local/agent-tunnels/:id", async (request, reply) => {
    if (!authorize(request, reply)) return reply;
    const body = updateAgentTunnelRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(reply);
    try {
      return { tunnel: tunnels.update(request.params.id, body.data) } satisfies AgentTunnelResponse;
    } catch (error) {
      return failed(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/local/agent-tunnels/:id", async (request, reply) => {
    if (!authorize(request, reply)) return reply;
    try {
      tunnels.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return failed(reply, error);
    }
  });
}
