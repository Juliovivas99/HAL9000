import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { runOpenAiAgentLoop } from "./openaiAgent.js";
import type { AgentEvent } from "@hal/events";

const sessionId = "550e8400-e29b-41d4-a716-446655440000";
const runId = "550e8400-e29b-41d4-a716-446655440001";

function collectEvents(emit: (event: AgentEvent) => Promise<void> | void) {
  const events: AgentEvent[] = [];
  const wrapped = (async (e) => {
    events.push(e as AgentEvent);
    await emit(e as AgentEvent);
  }) as import("./openaiAgent.js").EmitFn;
  return { events, emit: wrapped };
}

describe("runOpenAiAgentLoop", () => {
  it("returns assistant text when model responds without tools", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            yield { choices: [{ delta: { content: "Hello" } }] };
            yield { choices: [{ delta: { content: " world" } }] };
            yield { choices: [{ delta: {} }] };
          }),
        },
      },
    } as unknown as OpenAI;

    const emitted: string[] = [];
    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
      executeTool: async () => ({}),
      emit: (async (e) => {
        if (e.type === "token_delta" && "text" in e.payload) {
          emitted.push(e.payload.text);
        }
      }) as import("./openaiAgent.js").EmitFn,
      signal: new AbortController().signal,
      maxToolRounds: 2,
    });

    expect(out.lastAssistantText).toBe("Hello world");
    expect(emitted.join("")).toBe("Hello world");
  });

  it("executes a tool and continues until a final assistant message", async () => {
    let callCount = 0;
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            callCount += 1;
            if (callCount === 1) {
              yield {
                choices: [
                  {
                    delta: {
                      tool_calls: [{ index: 0, id: "call_1", function: { name: "web_search", arguments: "" } }],
                    },
                  },
                ],
              };
              yield {
                choices: [
                  {
                    delta: {
                      tool_calls: [{ index: 0, function: { arguments: "{\"query\":\"hal\"}" } }],
                    },
                  },
                ],
              };
              return;
            }
            yield { choices: [{ delta: { content: "Done" } }] };
          }),
        },
      },
    } as unknown as OpenAI;

    const executeTool = vi.fn(async () => ({ results: [] }));
    const { events, emit } = collectEvents(async () => undefined);

    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "search hal" }],
      executeTool,
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 4,
    });

    expect(out.lastAssistantText).toBe("Done");
    expect(executeTool).toHaveBeenCalledOnce();
    expect(events.some((e) => e.type === "tool_call" && e.payload.name === "web_search")).toBe(true);
    expect(events.some((e) => e.type === "tool_result" && e.payload.ok === true)).toBe(true);
  });

  it("emits max_tool_rounds when tool rounds are exhausted", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            yield {
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, id: "call_1", function: { name: "web_search", arguments: "{\"query\":\"x\"}" } }],
                  },
                },
              ],
            };
          }),
        },
      },
    } as unknown as OpenAI;

    const { events, emit } = collectEvents(async () => undefined);

    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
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

  it("emits agent_aborted when signal is aborted mid-stream", async () => {
    const ac = new AbortController();
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            yield { choices: [{ delta: { content: "partial" } }] };
            ac.abort();
            yield { choices: [{ delta: { content: " more" } }] };
          }),
        },
      },
    } as unknown as OpenAI;

    const { events, emit } = collectEvents(async () => undefined);

    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "abort" }],
      executeTool: async () => ({}),
      emit,
      signal: ac.signal,
    });

    expect(out.lastAssistantText).toBe("");
    expect(events.some((e) => e.type === "error" && e.payload.code === "agent_aborted")).toBe(true);
  });

  it("returns unknown_tool without executing the tool", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            yield {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_x", function: { name: "missing_tool", arguments: "{\"a\":1}" } },
                    ],
                  },
                },
              ],
            };
          }),
        },
      },
    } as unknown as OpenAI;

    const executeTool = vi.fn(async () => ({}));
    const { events, emit } = collectEvents(async () => undefined);

    await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "tool" }],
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

  it("fails closed on invalid tool-call JSON", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            yield {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_bad", function: { name: "web_search", arguments: "{not-json" } },
                    ],
                  },
                },
              ],
            };
          }),
        },
      },
    } as unknown as OpenAI;

    const executeTool = vi.fn(async () => ({}));
    const { events, emit } = collectEvents(async () => undefined);

    await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "bad json" }],
      executeTool,
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 2,
    });

    expect(executeTool).not.toHaveBeenCalled();
    expect(
      events.some(
        (e) => e.type === "tool_result" && e.payload.ok === false && e.payload.error === "invalid_tool_args_json"
      )
    ).toBe(true);
  });

  it("emits tool_result error when tool execution throws", async () => {
    let callCount = 0;
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            callCount += 1;
            if (callCount === 1) {
              yield {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: "call_1", function: { name: "web_search", arguments: "{\"query\":\"x\"}" } },
                      ],
                    },
                  },
                ],
              };
              return;
            }
            yield { choices: [{ delta: { content: "recovered" } }] };
          }),
        },
      },
    } as unknown as OpenAI;

    const { events, emit } = collectEvents(async () => undefined);

    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "fail tool" }],
      executeTool: async () => {
        throw new Error("tool exploded");
      },
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 3,
    });

    expect(out.lastAssistantText).toBe("recovered");
    expect(
      events.some((e) => e.type === "tool_result" && e.payload.ok === false && e.payload.error === "tool exploded")
    ).toBe(true);
  });

  it("emits validation failure for invalid tool args", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            yield {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_1", function: { name: "web_search", arguments: "{\"query\":\"\"}" } },
                    ],
                  },
                },
              ],
            };
          }),
        },
      },
    } as unknown as OpenAI;

    const executeTool = vi.fn(async () => ({}));
    const { events, emit } = collectEvents(async () => undefined);

    await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "validate" }],
      executeTool,
      emit,
      signal: new AbortController().signal,
      maxToolRounds: 2,
    });

    expect(executeTool).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === "tool_result" && e.payload.ok === false)).toBe(true);
  });

  it("retries retryable stream errors and succeeds", async () => {
    let attempts = 0;
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            attempts += 1;
            if (attempts === 1) {
              throw Object.assign(new Error("rate limit"), { status: 429 });
            }
            yield { choices: [{ delta: { content: "after retry" } }] };
          }),
        },
      },
    } as unknown as OpenAI;

    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "retry" }],
      executeTool: async () => ({}),
      emit: (async () => undefined) as import("./openaiAgent.js").EmitFn,
      signal: new AbortController().signal,
    });

    expect(out.lastAssistantText).toBe("after retry");
    expect(attempts).toBe(2);
  });

  it("emits llm_stream_error after retry exhaustion", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockImplementation(async function* () {
            throw Object.assign(new Error("503 unavailable"), { status: 503 });
          }),
        },
      },
    } as unknown as OpenAI;

    const { events, emit } = collectEvents(async () => undefined);

    const out = await runOpenAiAgentLoop({
      client,
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "fail" }],
      executeTool: async () => ({}),
      emit,
      signal: new AbortController().signal,
    });

    expect(out.lastAssistantText).toBe("");
    expect(events.some((e) => e.type === "error" && e.payload.code === "llm_stream_error")).toBe(true);
  });
});
