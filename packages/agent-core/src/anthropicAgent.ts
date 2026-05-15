import Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent } from "@hal/events";
import { getToolDefinition } from "@hal/tools";
import type { ToolExecutor, EmitFn } from "./openaiAgent.js";

const ANTHROPIC_TOOLS: Anthropic.Tool[] = [
  {
    name: "web_search",
    description: "Search the public web for a query.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "memory_append",
    description: "Append a durable note to session scratchpad.",
    input_schema: {
      type: "object",
      properties: { note: { type: "string" } },
      required: ["note"],
    },
  },
  {
    name: "browser_goto",
    description: "Open a URL in a controlled browser session.",
    input_schema: {
      type: "object",
      properties: {
        browserSessionId: { type: "string" },
        url: { type: "string" },
      },
      required: ["browserSessionId", "url"],
    },
  },
  {
    name: "browser_click",
    description: "Click an element via CSS selector.",
    input_schema: {
      type: "object",
      properties: {
        browserSessionId: { type: "string" },
        selector: { type: "string" },
      },
      required: ["browserSessionId", "selector"],
    },
  },
  {
    name: "browser_fill",
    description: "Fill an input via CSS selector.",
    input_schema: {
      type: "object",
      properties: {
        browserSessionId: { type: "string" },
        selector: { type: "string" },
        value: { type: "string" },
      },
      required: ["browserSessionId", "selector", "value"],
    },
  },
  {
    name: "browser_screenshot",
    description: "Capture a PNG screenshot of the current page.",
    input_schema: {
      type: "object",
      properties: {
        browserSessionId: { type: "string" },
        fullPage: { type: "boolean" },
      },
      required: ["browserSessionId"],
    },
  },
  {
    name: "browser_extract",
    description: "Extract visible text from the page or a selector.",
    input_schema: {
      type: "object",
      properties: {
        browserSessionId: { type: "string" },
        selector: { type: "string" },
      },
      required: ["browserSessionId"],
    },
  },
  {
    name: "browser_close",
    description: "Close a browser session and release resources.",
    input_schema: {
      type: "object",
      properties: { browserSessionId: { type: "string" } },
      required: ["browserSessionId"],
    },
  },
];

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
  const maxRounds = input.maxToolRounds ?? 16;
  const conversation = [...input.messages];
  let lastAssistantText = "";

  for (let round = 0; round < maxRounds; round++) {
    if (input.signal.aborted) break;

    const t0 = Date.now();
    const stream = input.client.messages.stream({
      model: input.model,
      max_tokens: 4096,
      system: input.systemPrompt,
      tools: ANTHROPIC_TOOLS,
      messages: conversation,
    });

    let assistantText = "";

    for await (const event of stream) {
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

    const final = await stream.finalMessage();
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
      const def = getToolDefinition(tu.name);
      const validated = def ? def.parameters.safeParse(tu.input) : { success: false as const, error: { message: "unknown" } };

      await input.emit({
        v: 1,
        sessionId: input.sessionId,
        runId: input.runId,
        type: "tool_call",
        payload: { id: tu.id, name: tu.name, args: (tu.input ?? {}) as Record<string, unknown> },
      } as AgentEvent);

      if (!def || !validated.success) {
        const err = !def ? "unknown_tool" : !validated.success ? validated.error.message : "invalid";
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

  return { lastAssistantText };
}
