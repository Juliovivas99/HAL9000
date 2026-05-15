import { PrismaClient } from "@prisma/client";

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  datasources: {
    db: {
      url: process.env.DATABASE_URL,
    },
  },
});

export async function appendAgentEvent(input: {
  sessionId: string;
  seq: number;
  runId?: string;
  type: string;
  payload: unknown;
}) {
  return prisma.agentEventLog.create({
    data: {
      sessionId: input.sessionId,
      seq: input.seq,
      runId: input.runId,
      type: input.type,
      payload: input.payload as object,
    },
  });
}

export async function nextEventSeq(sessionId: string): Promise<number> {
  const agg = await prisma.agentEventLog.aggregate({
    where: { sessionId },
    _max: { seq: true },
  });
  return (agg._max.seq ?? -1) + 1;
}

export async function replayEvents(sessionId: string, fromSeq?: number) {
  return prisma.agentEventLog.findMany({
    where: {
      sessionId,
      ...(fromSeq !== undefined ? { seq: { gte: fromSeq } } : {}),
    },
    orderBy: { seq: "asc" },
  });
}

export * from "@prisma/client";
