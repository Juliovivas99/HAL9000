import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { runAgentSession } from "./runSession.js";
import { runOpenAiAgentLoop } from "./openaiAgent.js";
import { runAnthropicAgentLoop } from "./anthropicAgent.js";

vi.mock("./openaiAgent.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./openaiAgent.js")>();
  return { ...actual, runOpenAiAgentLoop: vi.fn(actual.runOpenAiAgentLoop) };
});

vi.mock("./anthropicAgent.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./anthropicAgent.js")>();
  return { ...actual, runAnthropicAgentLoop: vi.fn(actual.runAnthropicAgentLoop) };
});

const sessionId = "550e8400-e29b-41d4-a716-446655440000";
const runId = "550e8400-e29b-41d4-a716-446655440001";

describe("runAgentSession conversation reload", () => {
  it("loads prior user/assistant messages and scratchpad into the OpenAI loop", async () => {
    vi.mocked(runOpenAiAgentLoop).mockResolvedValueOnce({ lastAssistantText: "ok" });

    process.env.OPENAI_API_KEY = "test-key";
    await runAgentSession({
      provider: "openai",
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "base",
      userText: "latest question",
      priorMessages: [
        { role: "user", content: "first question" },
        { role: "assistant", content: "first answer" },
        { role: "scratchpad", content: "remember this" },
      ],
      executeTool: async () => ({}),
      emit: async () => undefined,
      signal: new AbortController().signal,
    });

    expect(runOpenAiAgentLoop).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.stringContaining("## Session scratchpad"),
        messages: [
          { role: "user", content: "first question" },
          { role: "assistant", content: "first answer" },
          { role: "user", content: "latest question" },
        ],
      })
    );
  });

  it("loads prior messages and scratchpad into the Anthropic loop", async () => {
    vi.mocked(runAnthropicAgentLoop).mockResolvedValueOnce({ lastAssistantText: "ok" });

    process.env.ANTHROPIC_API_KEY = "test-key";
    await runAgentSession({
      provider: "anthropic",
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "base",
      userText: "latest question",
      priorMessages: [
        { role: "user", content: "first question" },
        { role: "assistant", content: "first answer" },
        { role: "scratchpad", content: "remember this" },
      ],
      executeTool: async () => ({}),
      emit: async () => undefined,
      signal: new AbortController().signal,
    });

    expect(runAnthropicAgentLoop).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.stringContaining("- remember this"),
        messages: [
          { role: "user", content: "first question" },
          { role: "assistant", content: "first answer" },
          { role: "user", content: "latest question" },
        ],
      })
    );
  });

  it("creates provider clients from env keys", async () => {
    vi.mocked(runOpenAiAgentLoop).mockResolvedValueOnce({ lastAssistantText: "ok" });
    process.env.OPENAI_API_KEY = "test-key";

    await runAgentSession({
      provider: "openai",
      sessionId,
      runId,
      model: "gpt-test",
      systemPrompt: "base",
      userText: "hi",
      executeTool: async () => ({}),
      emit: async () => undefined,
      signal: new AbortController().signal,
    });

    expect(runOpenAiAgentLoop).toHaveBeenCalledWith(
      expect.objectContaining({
        client: expect.any(OpenAI),
      })
    );

    vi.mocked(runAnthropicAgentLoop).mockResolvedValueOnce({ lastAssistantText: "ok" });
    process.env.ANTHROPIC_API_KEY = "test-key";

    await runAgentSession({
      provider: "anthropic",
      sessionId,
      runId,
      model: "claude-test",
      systemPrompt: "base",
      userText: "hi",
      executeTool: async () => ({}),
      emit: async () => undefined,
      signal: new AbortController().signal,
    });

    expect(runAnthropicAgentLoop).toHaveBeenCalledWith(
      expect.objectContaining({
        client: expect.any(Anthropic),
      })
    );
  });
});
