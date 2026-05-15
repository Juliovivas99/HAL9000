import Redis from "ioredis";
import { Queue, QueueEvents } from "bullmq";
import type { BrowserCommand } from "@hal/browser-runtime";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

/** BullMQ requires `maxRetriesPerRequest: null` on ioredis connections it uses. */
const redisConnection = { maxRetriesPerRequest: null as const };

export const redis = new Redis(REDIS_URL, redisConnection);
export const redisPublisher = new Redis(REDIS_URL, redisConnection);
export const redisSubscriber = new Redis(REDIS_URL, redisConnection);

export const browserQueue = new Queue<{ sessionId: string; browserSessionId: string; command: BrowserCommand }>(
  "hal-browser",
  { connection: redis }
);

export const browserQueueEvents = new QueueEvents("hal-browser", {
  connection: new Redis(REDIS_URL, redisConnection),
});

export const browserQueueReady = browserQueueEvents.waitUntilReady().catch(() => undefined);

export async function executeBrowserTool(
  sessionId: string,
  browserSessionId: string,
  command: BrowserCommand
): Promise<unknown> {
  await browserQueueReady;
  const job = await browserQueue.add(
    "run",
    { sessionId, browserSessionId, command },
    { removeOnComplete: 1000, removeOnFail: 5000 }
  );
  return job.waitUntilFinished(browserQueueEvents, 120_000);
}
