import { Worker } from "bullmq";
import Redis from "ioredis";
import pino from "pino";
import type { BrowserCommand } from "@hal/browser-runtime";
import { BrowserSessionPool } from "@hal/browser-runtime";

const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const pool = new BrowserSessionPool({ maxSessions: Number(process.env.BROWSER_POOL_MAX ?? 8) });

new Worker<{ sessionId: string; browserSessionId: string; command: BrowserCommand }>(
  "hal-browser",
  async (job) => {
    const { sessionId, browserSessionId, command } = job.data;
    const key = `${sessionId}::${browserSessionId}`;
    log.info({ jobId: job.id, key, op: command.op }, "browser job");
    return pool.runCommand(key, command);
  },
  { connection }
);

log.info("hal-browser worker started");
