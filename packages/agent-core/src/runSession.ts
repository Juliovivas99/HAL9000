import Anthropic from "@anthropic-ai/sdk";
import { runAnthropicAgentLoop } from "./anthropicAgent.js";
import { runOpenAiAgentLoop } from "./openaiAgent.js";
import type { ToolExecutor, EmitFn } from "./openaiAgent.js";
import OpenAI from "openai";

export type { ToolExecutor, EmitFn } from "./openaiAgent.js";
export { runOpenAiAgentLoop } from "./openaiAgent.js";
export { runAnthropicAgentLoop } from "./anthropicAgent.js";

export type UnifiedAgentInput = {
  provider: "openai" | "anthropic";
  sessionId: string;
  runId: string;
  model: string;
  systemPrompt: string;
  userText: string;
  executeTool: ToolExecutor;
  emit: EmitFn;
  signal: AbortSignal;
  openaiApiKey?: string;
  anthropicApiKey?: string;
};

export async function runAgentSession(input: UnifiedAgentInput): Promise<{ lastAssistantText: string }> {
  if (input.provider === "openai") {
    const key = input.openaiApiKey ?? process.env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY missing");
    const client = new OpenAI({ apiKey: key });
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: "user", content: input.userText }];
    return runOpenAiAgentLoop({
      client,
      sessionId: input.sessionId,
      runId: input.runId,
      model: input.model,
      systemPrompt: input.systemPrompt,
      messages,
      executeTool: input.executeTool,
      emit: input.emit,
      signal: input.signal,
    });
  }

  const key = input.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY missing");
  const client = new Anthropic({ apiKey: key });
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: input.userText }];
  return runAnthropicAgentLoop({
    client,
    sessionId: input.sessionId,
    runId: input.runId,
    model: input.model,
    systemPrompt: input.systemPrompt,
    messages,
    executeTool: input.executeTool,
    emit: input.emit,
    signal: input.signal,
  });
}
