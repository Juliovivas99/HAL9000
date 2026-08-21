import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { runAnthropicAgentLoop } from "./anthropicAgent.js";
import type { AgentEvent } from "@hal/events";
import { TOOL_DEFINITIONS, toAnthropicTools } from "@hal/tools";

const sessionId = "550e8400-e29b-41d4-a716-446655440000";
const runId = "550e8400-e29b-41d4-a716-446655440001";

function collectEvents() {
  const events: AgentEvent[] = [];
  const emit = (async (e) => {
    events.push(e as AgentEvent);
  }) as import("./openaiAgent.js").EmitFn;
  return { events, emit };
}

describe("toAnthropicTools", () => {
  it("mirrors TOOL_DEFINITIONS without drift", () => {
    const tools = toAnthropicTools();
    expect(tools).toHaveLength(TOOL_DEFINITIONS.length);
    expect(tools.map((t) => t.name).sort()).toEqual(TOOL_DEFINITIONS.map((t) => t.name).sort());
    for (const tool of tools) {
      const def = TOOL_DEFINITIONS.find((d) => d.name === tool.name);
      expect(def?.description).toBe(tool.description);
      expect(tool.input_schema.type).toBe("object");
    }
  });
});

describe("runAnthropicAgentLoop", () => {
  it("returns assistant text when model responds without tools", async () => {
    const finalMessage = {
      content: [{ type: "text", text: "Hello anthropic" }],
    };

    const stream = {
      [Symbol.asyncIterator]: async function* () {
        yield { type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } };
        yield { type: "content_block_delta", delta: { type: "text_delta", text: " anthropic" } };
      },
      finalMessage: vi.fn().mockResolvedValue(finalMessage),
    };

    const client = {
      messages: {
        stream: vi.fn().mockReturnValue(stream),
      },
    } as unknown as Anthropic;

    const { events, emit } = collectEvents();
    const out = await runAnthropicAgentLoop({
      client,
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
      executeTool: async () => ({}),
      emit,
      signal: new AbortController().signal,
    });

    expect(out.lastAssistantText).toBe("Hello anthropic");
    expect(events.some((e) => e.type === "assistant_message")).toBe(true);
    expect(client.messages.stream).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: toAnthropicTools(),
      })
    );
  });

  it("executes tool_use blocks and validates before execution", async () => {
    const firstFinal = {
      content: [{ type: "tool_use", id: "toolu_1", name: "web_search", input: { query: "hal" } }],
    };
    const secondFinal = {
      content: [{ type: "text", text: "found it" }],
    };

    let call = 0;
    const client = {
      messages: {
        stream: vi.fn().mockImplementation(() => {
          call += 1;
          const finalMessage = call === 1 ? firstFinal : secondFinal;
          return {
            [Symbol.asyncIterator]: async function* () {
              if (call === 2) {
                yield { type: "content_block_delta", delta: { type: "text_delta", text: "found it" } };
              }
            },
            finalMessage: vi.fn().mockResolvedValue(finalMessage),
          };
        }),
      },
    } as unknown as Anthropic;

    const executeTool = vi.fn(async () => ({ results: [] }));
    const { events, emit } = collectEvents();

    const out = await runAnthropicAgentLoop({
      client,
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "search" }],
      executeTool,
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 3,
    });

    expect(out.lastAssistantText).toBe("found it");
    expect(executeTool).toHaveBeenCalledOnce();
    expect(events.some((e) => e.type === "tool_result" && e.payload.ok === true)).toBe(true);
  });

  it("emits max_tool_rounds when rounds are exhausted", async () => {
    const finalMessage = {
      content: [{ type: "tool_use", id: "toolu_1", name: "web_search", input: { query: "x" } }],
    };

    const client = {
      messages: {
        stream: vi.fn().mockReturnValue({
          [Symbol.asyncIterator]: async function* () {
            yield { type: "content_block_delta", delta: { type: "text_delta", text: "" } };
          },
          finalMessage: vi.fn().mockResolvedValue(finalMessage),
        }),
      },
    } as unknown as Anthropic;

    const { events, emit } = collectEvents();

    const out = await runAnthropicAgentLoop({
      client,
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "loop" }],
      executeTool: async () => ({ ok: true }),
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 1,
    });

    expect(out.lastAssistantText).toBe("");
    expect(events.some((e) => e.type === "error" && e.payload.code === "max_tool_rounds")).toBe(true);
  });

  it("emits agent_aborted when signal aborts mid-stream", async () => {
    const ac = new AbortController();
    const client = {
      messages: {
        stream: vi.fn().mockReturnValue({
          [Symbol.asyncIterator]: async function* () {
            yield { type: "content_block_delta", delta: { type: "text_delta", text: "partial" } };
            ac.abort();
          },
          finalMessage: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "partial" }] }),
        }),
      },
    } as unknown as Anthropic;

    const { events, emit } = collectEvents();

    const out = await runAnthropicAgentLoop({
      client,
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "abort" }],
      executeTool: async () => ({}),
      emit,
      signal: ac.signal,
    });

    expect(out.lastAssistantText).toBe("");
    expect(events.some((e) => e.type === "error" && e.payload.code === "agent_aborted")).toBe(true);
  });

  it("handles unknown tools without executing", async () => {
    const finalMessage = {
      content: [{ type: "tool_use", id: "toolu_x", name: "missing_tool", input: { a: 1 } }],
    };

    const client = {
      messages: {
        stream: vi.fn().mockReturnValue({
          [Symbol.asyncIterator]: async function* () {
            yield { type: "content_block_delta", delta: { type: "text_delta", text: "" } };
          },
          finalMessage: vi.fn().mockResolvedValue(finalMessage),
        }),
      },
    } as unknown as Anthropic;

    const executeTool = vi.fn(async () => ({}));
    const { events, emit } = collectEvents();

    await runAnthropicAgentLoop({
      client,
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "unknown" }],
      executeTool,
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 2,
    });

    expect(executeTool).not.toHaveBeenCalled();
    expect(
      events.some((e) => e.type === "tool_result" && e.payload.ok === false && e.payload.error === "unknown_tool")
    ).toBe(true);
  });
});
