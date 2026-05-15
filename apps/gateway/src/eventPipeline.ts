import type { AgentEvent } from "@hal/events";
import { AgentEventSchema } from "@hal/events";
import { appendAgentEvent, nextEventSeq } from "@hal/db";

function channelForSession(sessionId: string) {
  return `hal:session:${sessionId}`;
}

export async function persistAndBroadcast(
  sessionId: string,
  event: AgentEvent,
  redisPublish: (channel: string, message: string) => Promise<number>
) {
  await appendAgentEvent({
    sessionId,
    seq: event.seq,
    runId: event.runId,
    type: event.type,
    payload: event.payload,
  });
  // Fan-out to WebSocket clients happens only via Redis `pmessage` → `broadcast`
  // in the gateway process. Avoid calling `broadcast` here or every client receives
  // the same event twice (direct send + subscriber echo on the same node).
  await redisPublish(channelForSession(sessionId), JSON.stringify(event));
}

export async function emitEvent(
  sessionId: string,
  partial: Omit<AgentEvent, "seq" | "ts" | "v" | "sessionId"> & { v?: 1; sessionId?: string },
  redisPublish: (channel: string, message: string) => Promise<number>
) {
  const seq = await nextEventSeq(sessionId);
  const event = AgentEventSchema.parse({
    v: 1,
    ...partial,
    sessionId,
    seq,
    ts: new Date().toISOString(),
  });
  await persistAndBroadcast(sessionId, event, redisPublish);
}
