import type { AgentEvent } from "@hal/events";
import OpenAI from "openai";
import { toOpenAITools } from "@hal/tools";
import { getToolDefinition } from "@hal/tools";
import {
  DEFAULT_MAX_TOOL_ROUNDS,
  finalizeAgentLoop,
  withLlmRetry,
} from "./agentLoopCommon.js";

export type EmitFn = (event: Omit<AgentEvent, "seq" | "ts"> & { seq?: number; ts?: string }) => Promise<void> | void;

export type ToolExecutor = (input: {
  runId: string;
  sessionId: string;
  toolCallId: string;
  name: string;
  args: unknown;
}) => Promise<unknown>;

export type OpenAiAgentLoopInput = {
  client: OpenAI;
  sessionId: string;
  runId: string;
  model: string;
  systemPrompt: string;
  messages: OpenAI.Chat.ChatCompletionMessageParam[];
  executeTool: ToolExecutor;
  emit: EmitFn;
  signal: AbortSignal;
  maxToolRounds?: number;
};

export async function runOpenAiAgentLoop(input: OpenAiAgentLoopInput): Promise<{ lastAssistantText: string }> {
  const maxRounds = input.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const tools = toOpenAITools();
  const conversation = [...input.messages];
  let lastAssistantText = "";
  let completedNaturally = false;

  for (let round = 0; round < maxRounds; round++) {
    if (input.signal.aborted) break;

    let assistant = "";
    const toolCallBuffers = new Map<number, { id?: string; name?: string; args: string }>();
    const t0 = Date.now();

    try {
      await withLlmRetry(
        async () => {
          assistant = "";
          toolCallBuffers.clear();

          const stream = await input.client.chat.completions.create({
            model: input.model,
            stream: true,
            tools,
            tool_choice: "auto",
            messages: [{ role: "system", content: input.systemPrompt }, ...conversation],
          });

          for await (const part of stream) {
            if (input.signal.aborted) break;

            const choice = part.choices[0];
            if (!choice) continue;
            const delta = choice.delta;
            if (delta.content) {
              assistant += delta.content;
              await input.emit({
                v: 1,
                sessionId: input.sessionId,
                runId: input.runId,
                type: "token_delta",
                payload: { text: delta.content },
              } as AgentEvent);
            }
            if (delta.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                const cur = toolCallBuffers.get(idx) ?? { args: "" };
                if (tc.id) cur.id = tc.id;
                if (tc.function?.name) cur.name = tc.function.name;
                if (tc.function?.arguments) cur.args += tc.function.arguments;
                toolCallBuffers.set(idx, cur);
              }
            }
          }
        },
        { signal: input.signal }
      );
    } catch (err) {
      if (input.signal.aborted) break;
      const message = err instanceof Error ? err.message : String(err);
      await input.emit({
        v: 1,
        sessionId: input.sessionId,
        runId: input.runId,
        type: "error",
        payload: { code: "llm_stream_error", message },
      } as AgentEvent);
      break;
    }

    if (input.signal.aborted) break;

    const latencyMs = Date.now() - t0;
    await input.emit({
      v: 1,
      sessionId: input.sessionId,
      runId: input.runId,
      type: "metrics",
      payload: { model: input.model, provider: "openai", latencyMs },
    } as AgentEvent);

    const finishedCalls = [...toolCallBuffers.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .filter((v) => v.id && v.name);

    if (finishedCalls.length === 0) {
      if (assistant.trim()) {
        lastAssistantText = assistant;
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "assistant_message",
          payload: { text: assistant },
        } as AgentEvent);
        conversation.push({ role: "assistant", content: assistant });
      }
      completedNaturally = true;
      break;
    }

    await input.emit({
      v: 1,
      sessionId: input.sessionId,
      runId: input.runId,
      type: "assistant_message",
      payload: { text: assistant || "(tool calls)" },
    } as AgentEvent);

    conversation.push({
      role: "assistant",
      content: assistant || null,
      tool_calls: finishedCalls.map((c) => ({
        id: c.id!,
        type: "function" as const,
        function: { name: c.name!, arguments: c.args || "{}" },
      })),
    });

    for (const call of finishedCalls) {
      if (input.signal.aborted) break;

      const name = call.name!;
      const id = call.id!;
      let args: unknown;
      try {
        args = JSON.parse(call.args || "{}");
      } catch {
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_call",
          payload: { id, name, args: {} },
        } as AgentEvent);
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id, name, ok: false, error: "invalid_tool_args_json" },
        } as AgentEvent);
        conversation.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify({ ok: false, error: "invalid_tool_args_json" }),
        });
        continue;
      }

      const def = getToolDefinition(name);
      if (!def) {
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_call",
          payload: { id, name, args: args as Record<string, unknown> },
        } as AgentEvent);
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id, name, ok: false, error: "unknown_tool" },
        } as AgentEvent);
        conversation.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify({ ok: false, error: "unknown_tool" }),
        });
        continue;
      }

      const validated = def.parameters.safeParse(args);
      if (!validated.success) {
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_call",
          payload: { id, name, args: args as Record<string, unknown> },
        } as AgentEvent);
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id, name, ok: false, error: validated.error.message },
        } as AgentEvent);
        conversation.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify({ ok: false, error: validated.error.message }),
        });
        continue;
      }

      await input.emit({
        v: 1,
        sessionId: input.sessionId,
        runId: input.runId,
        type: "tool_call",
        payload: { id, name, args: validated.data as Record<string, unknown> },
      } as AgentEvent);

      try {
        const result = await input.executeTool({
          runId: input.runId,
          sessionId: input.sessionId,
          toolCallId: id,
          name,
          args: validated.data,
        });
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id, name, ok: true, result },
        } as AgentEvent);
        conversation.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify(result),
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id, name, ok: false, error: message },
        } as AgentEvent);
        conversation.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify({ ok: false, error: message }),
        });
      }
    }
  }

  return finalizeAgentLoop(input.emit, {
    sessionId: input.sessionId,
    runId: input.runId,
    signal: input.signal,
    completedNaturally,
    maxRounds,
    lastAssistantText,
  });
}
