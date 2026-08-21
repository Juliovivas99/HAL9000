import http from "node:http";
import pino from "pino";
import { WebSocketServer } from "ws";
import { safeParseAgentEvent } from "@hal/events";
import { replayEvents } from "@hal/db";
import { prisma } from "@hal/db";
import { handleClientMessage, abortSessionAgent, abortSessionTts } from "./wsHandlers.js";
import { redisPublisher, redisSubscriber } from "./runtime.js";

const log = pino({ level: process.env.LOG_LEVEL ?? "info" });

const PORT = Number(process.env.GATEWAY_PORT ?? 3333);
const TOKEN = process.env.GATEWAY_TOKEN ?? "dev-token";

type WsClient = { socket: import("ws").WebSocket; sessionId: string };
const clientsBySession = new Map<string, Set<WsClient>>();

function broadcast(sessionId: string, raw: string) {
  const set = clientsBySession.get(sessionId);
  if (!set) return;
  for (const c of set) {
    if (c.socket.readyState === 1) c.socket.send(raw);
  }
}

redisSubscriber.psubscribe("hal:session:*").then(() => log.info("redis psubscribe ok")).catch((e) => log.error({ e }, "redis sub failed"));

redisSubscriber.on("pmessage", (_pattern, channel, message) => {
  const prefix = "hal:session:";
  if (!channel.startsWith(prefix)) return;
  const sessionId = channel.slice(prefix.length);
  broadcast(sessionId, message);
});

const server = http.createServer(async (req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === "OPTIONS" && req.url === "/sessions") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (req.method === "POST" && req.url === "/sessions") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    const session = await prisma.agentSession.create({ data: { title: "New session" } });
    await prisma.persona.upsert({
      where: { name: "default" },
      create: {
        name: "default",
        description: "Default operator persona",
        systemPrompt:
          "You are HAL-Agent: a careful, tool-using assistant. Prefer tools for web/browser tasks. Be concise.",
      },
      update: {
        description: "Default operator persona",
      },
    });
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: session.id }));
    return;
  }

  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", async (socket, req) => {
  const url = new URL(req.url ?? "", "http://localhost");
  const token = url.searchParams.get("token") ?? "";
  const sessionId = url.searchParams.get("sessionId") ?? "";
  if (!sessionId || token !== TOKEN) {
    socket.close(4401, "unauthorized");
    return;
  }

  const client: WsClient = { socket, sessionId };
  let set = clientsBySession.get(sessionId);
  if (!set) {
    set = new Set();
    clientsBySession.set(sessionId, set);
  }
  set.add(client);

  const fromSeq = Number(url.searchParams.get("fromSeq") ?? "0");
  const rows = await replayEvents(sessionId, fromSeq);
  for (const row of rows) {
    const evt = {
      v: 1 as const,
      sessionId,
      seq: row.seq,
      ts: row.createdAt.toISOString(),
      runId: row.runId ?? undefined,
      type: row.type,
      payload: row.payload,
    };
    const parsed = safeParseAgentEvent(evt);
    if (parsed.success) socket.send(JSON.stringify(parsed.data));
  }

  socket.on("message", async (data) => {
    let rawPreview: string | undefined;
    try {
      const text = typeof data === "string" ? data : data.toString("utf8");
      rawPreview = text.length > 800 ? `${text.slice(0, 800)}…` : text;
      const msg = JSON.parse(text) as Record<string, unknown>;
      await handleClientMessage({
        msg,
        sessionId,
        redisPublish: (channel, message) => redisPublisher.publish(channel, message),
      });
    } catch (err) {
      // Use `err` (not `e`) so Pino's error serializer prints message/stack.
      log.error({ err, sessionId, rawPreview }, "ws message error");
    }
  });

  socket.on("close", () => {
    abortSessionAgent(sessionId);
    abortSessionTts(sessionId);
    set?.delete(client);
    if (set && set.size === 0) clientsBySession.delete(sessionId);
  });
});

server.listen(PORT, () => log.info({ PORT }, "gateway listening"));

process.on("SIGINT", async () => {
  await redisPublisher.quit();
  await redisSubscriber.quit();
  process.exit(0);
});
