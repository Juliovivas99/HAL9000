import Anthropic from "@anthropic-ai/sdk";
import { runAnthropicAgentLoop } from "./anthropicAgent.js";
import { runOpenAiAgentLoop } from "./openaiAgent.js";
import type { ToolExecutor, EmitFn } from "./openaiAgent.js";
import OpenAI from "openai";

export type { ToolExecutor, EmitFn } from "./openaiAgent.js";
export { runOpenAiAgentLoop } from "./openaiAgent.js";
export { runAnthropicAgentLoop } from "./anthropicAgent.js";

export type SessionMessage = {
  role: "user" | "assistant" | "scratchpad";
  content: string;
};

export type UnifiedAgentInput = {
  provider: "openai" | "anthropic";
  sessionId: string;
  runId: string;
  model: string;
  systemPrompt: string;
  userText: string;
  priorMessages?: SessionMessage[];
  executeTool: ToolExecutor;
  emit: EmitFn;
  signal: AbortSignal;
  maxToolRounds?: number;
  openaiApiKey?: string;
  anthropicApiKey?: string;
};

function buildSystemPrompt(base: string, priorMessages: SessionMessage[]): string {
  const scratchpadNotes = priorMessages.filter((m) => m.role === "scratchpad").map((m) => m.content.trim()).filter(Boolean);
  if (scratchpadNotes.length === 0) return base;
  return `${base}\n\n## Session scratchpad\n${scratchpadNotes.map((note) => `- ${note}`).join("\n")}`;
}

function buildOpenAiMessages(priorMessages: SessionMessage[], userText: string): OpenAI.Chat.ChatCompletionMessageParam[] {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
  for (const msg of priorMessages) {
    if (msg.role === "user") messages.push({ role: "user", content: msg.content });
    if (msg.role === "assistant") messages.push({ role: "assistant", content: msg.content });
  }
  messages.push({ role: "user", content: userText });
  return messages;
}

function buildAnthropicMessages(priorMessages: SessionMessage[], userText: string): Anthropic.MessageParam[] {
  const messages: Anthropic.MessageParam[] = [];
  for (const msg of priorMessages) {
    if (msg.role === "user") messages.push({ role: "user", content: msg.content });
    if (msg.role === "assistant") messages.push({ role: "assistant", content: msg.content });
  }
  messages.push({ role: "user", content: userText });
  return messages;
}

export async function runAgentSession(input: UnifiedAgentInput): Promise<{ lastAssistantText: string }> {
  const priorMessages = input.priorMessages ?? [];
  const systemPrompt = buildSystemPrompt(input.systemPrompt, priorMessages);

  if (input.provider === "openai") {
    const key = input.openaiApiKey ?? process.env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY missing");
    const client = new OpenAI({ apiKey: key });
    const messages = buildOpenAiMessages(
      priorMessages.filter((m) => m.role === "user" || m.role === "assistant"),
      input.userText
    );
    return runOpenAiAgentLoop({
      client,
      sessionId: input.sessionId,
      runId: input.runId,
      model: input.model,
      systemPrompt,
      messages,
      executeTool: input.executeTool,
      emit: input.emit,
      signal: input.signal,
      maxToolRounds: input.maxToolRounds,
    });
  }

  const key = input.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY missing");
  const client = new Anthropic({ apiKey: key });
  const messages = buildAnthropicMessages(
    priorMessages.filter((m) => m.role === "user" || m.role === "assistant"),
    input.userText
  );
  return runAnthropicAgentLoop({
    client,
    sessionId: input.sessionId,
    runId: input.runId,
    model: input.model,
    systemPrompt,
    messages,
    executeTool: input.executeTool,
    emit: input.emit,
    signal: input.signal,
    maxToolRounds: input.maxToolRounds,
  });
}
