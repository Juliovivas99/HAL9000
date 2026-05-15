import { z } from "zod";

export const agentEventTypes = [
  "token_delta",
  "assistant_message",
  "user_message",
  "tool_call",
  "tool_result",
  "plan_step",
  "browser_frame",
  "task_update",
  "error",
  "metrics",
  "system",
  "audio_chunk",
  "audio_end",
  "transcript_delta",
  "transcript_final",
] as const;

export type AgentEventType = (typeof agentEventTypes)[number];

const baseEnvelope = z.object({
  v: z.literal(1),
  sessionId: z.string().uuid(),
  seq: z.number().int().nonnegative(),
  ts: z.string().datetime(),
  runId: z.string().uuid().optional(),
});

const tokenDelta = baseEnvelope.extend({
  type: z.literal("token_delta"),
  payload: z.object({ text: z.string() }),
});

const assistantMessage = baseEnvelope.extend({
  type: z.literal("assistant_message"),
  payload: z.object({ text: z.string(), messageId: z.string().optional() }),
});

const userMessage = baseEnvelope.extend({
  type: z.literal("user_message"),
  payload: z.object({ text: z.string(), messageId: z.string().optional() }),
});

const toolCall = baseEnvelope.extend({
  type: z.literal("tool_call"),
  payload: z.object({
    id: z.string(),
    name: z.string(),
    args: z.record(z.unknown()),
  }),
});

const toolResult = baseEnvelope.extend({
  type: z.literal("tool_result"),
  payload: z.object({
    id: z.string(),
    name: z.string(),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().optional(),
  }),
});

const planStep = baseEnvelope.extend({
  type: z.literal("plan_step"),
  payload: z.object({
    step: z.number().int().nonnegative(),
    description: z.string(),
    status: z.enum(["pending", "active", "done", "failed"]),
  }),
});

const browserFrame = baseEnvelope.extend({
  type: z.literal("browser_frame"),
  payload: z.object({
    browserSessionId: z.string(),
    url: z.string(),
    title: z.string().optional(),
    screenshotBase64: z.string().optional(),
    note: z.string().optional(),
  }),
});

const taskUpdate = baseEnvelope.extend({
  type: z.literal("task_update"),
  payload: z.object({
    taskId: z.string(),
    name: z.string(),
    status: z.enum(["queued", "active", "completed", "failed"]),
    progress: z.number().min(0).max(1).optional(),
    detail: z.string().optional(),
  }),
});

const errorEvent = baseEnvelope.extend({
  type: z.literal("error"),
  payload: z.object({ code: z.string(), message: z.string(), detail: z.unknown().optional() }),
});

const metrics = baseEnvelope.extend({
  type: z.literal("metrics"),
  payload: z.object({
    model: z.string().optional(),
    provider: z.string().optional(),
    latencyMs: z.number().optional(),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
  }),
});

const system = baseEnvelope.extend({
  type: z.literal("system"),
  payload: z.object({ message: z.string(), level: z.enum(["info", "warn", "error"]).default("info") }),
});

const audioChunk = baseEnvelope.extend({
  type: z.literal("audio_chunk"),
  payload: z.object({
    format: z.enum(["pcm16", "mp3", "opus"]),
    dataBase64: z.string(),
    sampleRate: z.number().optional(),
  }),
});

const audioEnd = baseEnvelope.extend({
  type: z.literal("audio_end"),
  payload: z.object({ utteranceId: z.string().optional() }),
});

const transcriptDelta = baseEnvelope.extend({
  type: z.literal("transcript_delta"),
  payload: z.object({ text: z.string(), partial: z.boolean().default(true) }),
});

const transcriptFinal = baseEnvelope.extend({
  type: z.literal("transcript_final"),
  payload: z.object({ text: z.string() }),
});

export const AgentEventSchema = z.discriminatedUnion("type", [
  tokenDelta,
  assistantMessage,
  userMessage,
  toolCall,
  toolResult,
  planStep,
  browserFrame,
  taskUpdate,
  errorEvent,
  metrics,
  system,
  audioChunk,
  audioEnd,
  transcriptDelta,
  transcriptFinal,
]);

export type AgentEvent = z.infer<typeof AgentEventSchema>;

export function parseAgentEvent(raw: unknown): AgentEvent {
  return AgentEventSchema.parse(raw);
}

export function safeParseAgentEvent(raw: unknown) {
  return AgentEventSchema.safeParse(raw);
}
