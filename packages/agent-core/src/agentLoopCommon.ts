import type { AgentEvent } from "@hal/events";
import type { EmitFn } from "./openaiAgent.js";

export const DEFAULT_MAX_TOOL_ROUNDS = 16;
export const DEFAULT_LLM_MAX_ATTEMPTS = 3;
export const DEFAULT_LLM_BASE_DELAY_MS = 250;

export function isRetryableLlmError(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes("rate limit") || msg.includes("429")) return true;
    if (msg.includes("503") || msg.includes("502") || msg.includes("500")) return true;
    if (msg.includes("timeout") || msg.includes("econnreset") || msg.includes("socket hang up")) return true;
  }
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = Number((err as { status: unknown }).status);
    if (status === 429 || status >= 500) return true;
  }
  return false;
}

export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function withLlmRetry<T>(
  fn: () => Promise<T>,
  input: { signal: AbortSignal; maxAttempts?: number; baseDelayMs?: number }
): Promise<T> {
  const maxAttempts = input.maxAttempts ?? DEFAULT_LLM_MAX_ATTEMPTS;
  const baseDelayMs = input.baseDelayMs ?? DEFAULT_LLM_BASE_DELAY_MS;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (input.signal.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (input.signal.aborted) throw err;
      if (!isRetryableLlmError(err) || attempt >= maxAttempts) throw err;
      await sleep(baseDelayMs * 2 ** (attempt - 1), input.signal);
    }
  }

  throw lastErr;
}

export async function emitTerminalError(
  emit: EmitFn,
  input: { sessionId: string; runId: string; code: string; message: string; detail?: unknown }
): Promise<void> {
  await emit({
    v: 1,
    sessionId: input.sessionId,
    runId: input.runId,
    type: "error",
    payload: { code: input.code, message: input.message, detail: input.detail },
  } as AgentEvent);
}

export async function emitTerminalSystemError(
  emit: EmitFn,
  input: { sessionId: string; runId: string; message: string }
): Promise<void> {
  await emit({
    v: 1,
    sessionId: input.sessionId,
    runId: input.runId,
    type: "system",
    payload: { message: input.message, level: "error" },
  } as AgentEvent);
}

export async function finalizeAgentLoop(
  emit: EmitFn,
  input: {
    sessionId: string;
    runId: string;
    signal: AbortSignal;
    completedNaturally: boolean;
    maxRounds: number;
    lastAssistantText: string;
  }
): Promise<{ lastAssistantText: string }> {
  if (input.signal.aborted) {
    await emitTerminalError(emit, {
      sessionId: input.sessionId,
      runId: input.runId,
      code: "agent_aborted",
      message: "Agent run aborted",
    });
    return { lastAssistantText: input.lastAssistantText };
  }

  if (!input.completedNaturally) {
    await emitTerminalError(emit, {
      sessionId: input.sessionId,
      runId: input.runId,
      code: "max_tool_rounds",
      message: `Agent stopped after ${input.maxRounds} tool rounds`,
    });
  }

  return { lastAssistantText: input.lastAssistantText };
}
