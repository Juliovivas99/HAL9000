import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { runOpenAiAgentLoop } from "./openaiAgent.js";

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
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      runId: "550e8400-e29b-41d4-a716-446655440001",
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
});
