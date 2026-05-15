import type { AgentEvent } from "@hal/events";
import { AgentEventSchema } from "@hal/events";
import { appendAgentEvent, nextEventSeq } from "@hal/db";

function channelForSession(sessionId: string) {
  return `hal:session:${sessionId}`;
}

export async function persistAndBroadcast(
  sessionId: string,
  event: AgentEvent,
  redisPublish: (channel: string, message: string) => Promise<number>,
  broadcast: (sessionId: string, raw: string) => void
) {
  await appendAgentEvent({
    sessionId,
    seq: event.seq,
    runId: event.runId,
    type: event.type,
    payload: event.payload,
  });
  await redisPublish(channelForSession(sessionId), JSON.stringify(event));
  broadcast(sessionId, JSON.stringify(event));
}

export async function emitEvent(
  sessionId: string,
  partial: Omit<AgentEvent, "seq" | "ts" | "v" | "sessionId"> & { v?: 1; sessionId?: string },
  redisPublish: (channel: string, message: string) => Promise<number>,
  broadcast: (sessionId: string, raw: string) => void
) {
  const seq = await nextEventSeq(sessionId);
  const event = AgentEventSchema.parse({
    v: 1,
    ...partial,
    sessionId,
    seq,
    ts: new Date().toISOString(),
  });
  await persistAndBroadcast(sessionId, event, redisPublish, broadcast);
}
