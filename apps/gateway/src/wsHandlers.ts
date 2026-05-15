import { randomUUID } from "node:crypto";
import type { AgentEvent } from "@hal/events";
import { AgentEventSchema } from "@hal/events";
import { nextEventSeq, prisma } from "@hal/db";
import { runAgentSession } from "@hal/agent-core";
import { executeBrowserTool } from "./runtime.js";
import { emitEvent, persistAndBroadcast } from "./eventPipeline.js";
import { streamAssistantTts } from "./voiceTts.js";

const ttsAbortBySession = new Map<string, AbortController>();

async function reportAgentPipelineError(
  sessionId: string,
  err: unknown,
  redisPublish: (channel: string, message: string) => Promise<number>
) {
  const message = err instanceof Error ? err.message : String(err);
  await emitEvent(sessionId, { type: "system", payload: { message, level: "error" } }, redisPublish);
}

export function abortSessionTts(sessionId: string) {
  ttsAbortBySession.get(sessionId)?.abort();
  ttsAbortBySession.delete(sessionId);
}

export function createToolExecutor(ctx: {
  sessionId: string;
  runId: string;
  emitBrowserFrame: (input: {
    runId?: string;
    payload: {
      browserSessionId: string;
      url: string;
      title?: string;
      screenshotBase64?: string;
      note?: string;
    };
  }) => Promise<void>;
}) {
  const { sessionId, runId, emitBrowserFrame } = ctx;

  return async (t: { name: string; args: unknown }) => {
    const name = t.name;
    const args = t.args as Record<string, unknown>;
    const browserSessionId = String(args.browserSessionId ?? "default");

    if (name === "web_search") {
      const query = String(args.query ?? "");
      return {
        results: [
          {
            title: "Stub",
            url: "https://example.com",
            snippet: `No search provider configured. Query was: ${query}`,
          },
        ],
      };
    }

    if (name === "memory_append") {
      const note = String(args.note ?? "");
      await prisma.message.create({
        data: { sessionId, role: "scratchpad", content: note },
      });
      return { ok: true };
    }

    if (name === "browser_goto") {
      const res = (await executeBrowserTool(sessionId, browserSessionId, {
        op: "goto",
        url: String(args.url),
      })) as { ok?: boolean; data?: Record<string, unknown> };
      await emitBrowserFrame({
        runId,
        payload: {
          browserSessionId,
          url: String(args.url),
          screenshotBase64: typeof res?.data?.screenshotBase64 === "string" ? res.data.screenshotBase64 : undefined,
          title: typeof res?.data?.title === "string" ? res.data.title : undefined,
        },
      });
      return res;
    }
    if (name === "browser_click") {
      return executeBrowserTool(sessionId, browserSessionId, { op: "click", selector: String(args.selector) });
    }
    if (name === "browser_fill") {
      return executeBrowserTool(sessionId, browserSessionId, {
        op: "fill",
        selector: String(args.selector),
        value: String(args.value ?? ""),
      });
    }
    if (name === "browser_screenshot") {
      const res = (await executeBrowserTool(sessionId, browserSessionId, {
        op: "screenshot",
        fullPage: Boolean(args.fullPage),
      })) as { ok?: boolean; data?: Record<string, unknown> };
      await emitBrowserFrame({
        runId,
        payload: {
          browserSessionId,
          url: typeof res?.data?.url === "string" ? res.data.url : "",
          title: typeof res?.data?.title === "string" ? res.data.title : undefined,
          screenshotBase64: typeof res?.data?.screenshotBase64 === "string" ? res.data.screenshotBase64 : undefined,
        },
      });
      return res;
    }
    if (name === "browser_extract") {
      return executeBrowserTool(sessionId, browserSessionId, {
        op: "extract",
        selector: args.selector ? String(args.selector) : undefined,
      });
    }
    if (name === "browser_close") {
      return executeBrowserTool(sessionId, browserSessionId, { op: "close" });
    }

    throw new Error(`Unhandled tool: ${name}`);
  };
}

export async function handleClientMessage(input: {
  msg: Record<string, unknown>;
  sessionId: string;
  redisPublish: (channel: string, message: string) => Promise<number>;
}) {
  const { msg, sessionId, redisPublish } = input;
  const type = String(msg.type ?? "");

  if (type === "tts_cancel") {
    abortSessionTts(sessionId);
    await emitEvent(sessionId, { type: "system", payload: { message: "tts_cancelled", level: "info" } }, redisPublish);
    return;
  }

  if (type === "audio_chunk") {
    const format = String(msg.format ?? "pcm16");
    const dataBase64 = String(msg.dataBase64 ?? "");
    await emitEvent(
      sessionId,
      {
        type: "audio_chunk",
        payload: { format: format === "mp3" ? "mp3" : format === "opus" ? "opus" : "pcm16", dataBase64 },
      },
      redisPublish
    );
    return;
  }

  if (type === "audio_stop") {
    const provider = process.env.VOICE_STT_PROVIDER ?? "mock";
    const text =
      provider === "mock"
        ? String(msg.mockText ?? "(mock STT) user spoke")
        : String(msg.mockText ?? "");

    await emitEvent(sessionId, { type: "transcript_final", payload: { text } }, redisPublish);

    const runId = randomUUID();
    const providerName = (process.env.AGENT_DEFAULT_PROVIDER as "openai" | "anthropic") ?? "openai";
    const model =
      providerName === "openai"
        ? process.env.AGENT_DEFAULT_MODEL ?? "gpt-4o-mini"
        : process.env.AGENT_DEFAULT_MODEL_ANTHROPIC ?? "claude-3-5-sonnet-latest";

    const persona = await prisma.persona.findFirst({ where: { name: "default" } });
    const systemPrompt =
      persona?.systemPrompt ??
      "You are HAL-Agent: a careful, tool-using assistant. Prefer tools for web/browser tasks. Be concise.";

    await prisma.message.create({ data: { sessionId, role: "user", content: `[voice] ${text}` } });
    await emitEvent(sessionId, { type: "user_message", payload: { text } }, redisPublish);

    const emitWrapped = async (ev: Omit<AgentEvent, "seq" | "ts"> & { seq?: number; ts?: string }) => {
      const seq = await nextEventSeq(sessionId);
      const full = AgentEventSchema.parse({
        ...ev,
        v: 1,
        sessionId,
        seq,
        ts: new Date().toISOString(),
      });
      await persistAndBroadcast(sessionId, full, redisPublish);
    };

    const emitBrowserFrame = async (input: {
      runId?: string;
      payload: {
        browserSessionId: string;
        url: string;
        title?: string;
        screenshotBase64?: string;
        note?: string;
      };
    }) => {
      const seq = await nextEventSeq(sessionId);
      const full = AgentEventSchema.parse({
        v: 1,
        sessionId,
        seq,
        ts: new Date().toISOString(),
        type: "browser_frame",
        runId: input.runId,
        payload: input.payload,
      });
      await persistAndBroadcast(sessionId, full, redisPublish);
    };

    const toolExec = createToolExecutor({ sessionId, runId, emitBrowserFrame });

    try {
      const ac = new AbortController();
      const out = await runAgentSession({
        provider: providerName,
        sessionId,
        runId,
        model,
        systemPrompt,
        userText: text,
        signal: ac.signal,
        executeTool: async (t) => toolExec({ name: t.name, args: t.args }),
        emit: emitWrapped,
      });

      abortSessionTts(sessionId);
      const ttsAc = new AbortController();
      ttsAbortBySession.set(sessionId, ttsAc);
      await streamAssistantTts({
        sessionId,
        text: out.lastAssistantText,
        signal: ttsAc.signal,
        redisPublish,
      });

      await prisma.message.create({
        data: { sessionId, role: "assistant", content: "(streamed; see events)" },
      });
    } catch (err) {
      await reportAgentPipelineError(sessionId, err, redisPublish);
    } finally {
      ttsAbortBySession.delete(sessionId);
    }
    return;
  }

  if (type === "chat") {
    const userText = String(msg.text ?? "").trim();
    if (!userText) return;

    const runId = randomUUID();
    const providerName = (process.env.AGENT_DEFAULT_PROVIDER as "openai" | "anthropic") ?? "openai";
    const model =
      providerName === "openai"
        ? process.env.AGENT_DEFAULT_MODEL ?? "gpt-4o-mini"
        : process.env.AGENT_DEFAULT_MODEL_ANTHROPIC ?? "claude-3-5-sonnet-latest";

    const persona = await prisma.persona.findFirst({ where: { name: "default" } });
    let systemPrompt =
      persona?.systemPrompt ??
      "You are HAL-Agent: a careful, tool-using assistant. Prefer tools for web/browser tasks. Be concise.";

    const templateName = typeof msg.templateName === "string" ? msg.templateName : undefined;
    if (templateName) {
      const tpl = await prisma.promptTemplate.findUnique({ where: { name: templateName } });
      if (tpl) {
        systemPrompt += `\n\n## Prompt template: ${tpl.name}\n${tpl.template}`;
      }
    }

    await prisma.message.create({ data: { sessionId, role: "user", content: userText } });
    await emitEvent(sessionId, { type: "user_message", payload: { text: userText } }, redisPublish);

    const emitWrapped = async (ev: Omit<AgentEvent, "seq" | "ts"> & { seq?: number; ts?: string }) => {
      const seq = await nextEventSeq(sessionId);
      const full = AgentEventSchema.parse({
        ...ev,
        v: 1,
        sessionId,
        seq,
        ts: new Date().toISOString(),
      });
      await persistAndBroadcast(sessionId, full, redisPublish);
    };

    const emitBrowserFrame = async (input: {
      runId?: string;
      payload: {
        browserSessionId: string;
        url: string;
        title?: string;
        screenshotBase64?: string;
        note?: string;
      };
    }) => {
      const seq = await nextEventSeq(sessionId);
      const full = AgentEventSchema.parse({
        v: 1,
        sessionId,
        seq,
        ts: new Date().toISOString(),
        type: "browser_frame",
        runId: input.runId,
        payload: input.payload,
      });
      await persistAndBroadcast(sessionId, full, redisPublish);
    };

    const toolExec = createToolExecutor({ sessionId, runId, emitBrowserFrame });

    try {
      const ac = new AbortController();
      const out = await runAgentSession({
        provider: providerName,
        sessionId,
        runId,
        model,
        systemPrompt,
        userText,
        signal: ac.signal,
        executeTool: async (t) => toolExec({ name: t.name, args: t.args }),
        emit: emitWrapped,
      });

      abortSessionTts(sessionId);
      const ttsAc = new AbortController();
      ttsAbortBySession.set(sessionId, ttsAc);
      await streamAssistantTts({
        sessionId,
        text: out.lastAssistantText,
        signal: ttsAc.signal,
        redisPublish,
      });

      await prisma.message.create({
        data: { sessionId, role: "assistant", content: "(streamed; see events)" },
      });
    } catch (err) {
      await reportAgentPipelineError(sessionId, err, redisPublish);
    } finally {
      ttsAbortBySession.delete(sessionId);
    }
    return;
  }

  if (type === "ping") {
    await emitEvent(sessionId, { type: "system", payload: { message: "pong", level: "info" } }, redisPublish);
    return;
  }
}
