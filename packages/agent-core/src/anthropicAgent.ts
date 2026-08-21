import Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent } from "@hal/events";
import { getToolDefinition, toAnthropicTools } from "@hal/tools";
import type { ToolExecutor, EmitFn } from "./openaiAgent.js";
import {
  DEFAULT_MAX_TOOL_ROUNDS,
  finalizeAgentLoop,
  withLlmRetry,
} from "./agentLoopCommon.js";

export type AnthropicAgentLoopInput = {
  client: Anthropic;
  sessionId: string;
  runId: string;
  model: string;
  systemPrompt: string;
  messages: Anthropic.MessageParam[];
  executeTool: ToolExecutor;
  emit: EmitFn;
  signal: AbortSignal;
  maxToolRounds?: number;
};

export async function runAnthropicAgentLoop(input: AnthropicAgentLoopInput): Promise<{ lastAssistantText: string }> {
  const maxRounds = input.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const tools = toAnthropicTools();
  const conversation = [...input.messages];
  let lastAssistantText = "";
  let completedNaturally = false;

  for (let round = 0; round < maxRounds; round++) {
    if (input.signal.aborted) break;

    let assistantText = "";
    let final: Anthropic.Message;
    const t0 = Date.now();

    try {
      final = await withLlmRetry(
        async () => {
          assistantText = "";
          const stream = input.client.messages.stream({
            model: input.model,
            max_tokens: 4096,
            system: input.systemPrompt,
            tools,
            messages: conversation,
          });

          for await (const event of stream) {
            if (input.signal.aborted) break;
            if (event.type === "content_block_delta") {
              const delta = event.delta;
              if (delta.type === "text_delta" && delta.text) {
                assistantText += delta.text;
                await input.emit({
                  v: 1,
                  sessionId: input.sessionId,
                  runId: input.runId,
                  type: "token_delta",
                  payload: { text: delta.text },
                } as AgentEvent);
              }
            }
          }

          return stream.finalMessage();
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
      payload: { model: input.model, provider: "anthropic", latencyMs },
    } as AgentEvent);

    const toolUses: { id: string; name: string; input: unknown }[] = [];
    for (const block of final.content) {
      if (block.type === "tool_use") {
        toolUses.push({ id: block.id, name: block.name, input: block.input });
      }
    }

    if (toolUses.length === 0) {
      if (assistantText.trim()) {
        lastAssistantText = assistantText;
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "assistant_message",
          payload: { text: assistantText },
        } as AgentEvent);
      }
      conversation.push({ role: "assistant", content: final.content });
      completedNaturally = true;
      break;
    }

    await input.emit({
      v: 1,
      sessionId: input.sessionId,
      runId: input.runId,
      type: "assistant_message",
      payload: { text: assistantText || "(tool use)" },
    } as AgentEvent);

    conversation.push({ role: "assistant", content: final.content });

    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const tu of toolUses) {
      if (input.signal.aborted) break;

      const def = getToolDefinition(tu.name);
      const validated = def
        ? def.parameters.safeParse(tu.input)
        : { success: false as const, error: { message: "unknown_tool" } };

      if (!def || !validated.success) {
        const err = !def ? "unknown_tool" : validated.error!.message;
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_call",
          payload: { id: tu.id, name: tu.name, args: (tu.input ?? {}) as Record<string, unknown> },
        } as AgentEvent);
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id: tu.id, name: tu.name, ok: false, error: err },
        } as AgentEvent);
        toolResults.push({
          type: "tool_result",
          tool_use_id: tu.id,
          content: JSON.stringify({ ok: false, error: err }),
          is_error: true,
        });
        continue;
      }

      await input.emit({
        v: 1,
        sessionId: input.sessionId,
        runId: input.runId,
        type: "tool_call",
        payload: { id: tu.id, name: tu.name, args: validated.data as Record<string, unknown> },
      } as AgentEvent);

      try {
        const result = await input.executeTool({
          runId: input.runId,
          sessionId: input.sessionId,
          toolCallId: tu.id,
          name: tu.name,
          args: validated.data,
        });
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id: tu.id, name: tu.name, ok: true, result },
        } as AgentEvent);
        toolResults.push({
          type: "tool_result",
          tool_use_id: tu.id,
          content: JSON.stringify(result),
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await input.emit({
          v: 1,
          sessionId: input.sessionId,
          runId: input.runId,
          type: "tool_result",
          payload: { id: tu.id, name: tu.name, ok: false, error: message },
        } as AgentEvent);
        toolResults.push({
          type: "tool_result",
          tool_use_id: tu.id,
          content: JSON.stringify({ ok: false, error: message }),
          is_error: true,
        });
      }
    }

    conversation.push({ role: "user", content: toolResults });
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
