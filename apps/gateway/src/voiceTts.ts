import { AgentEventSchema } from "@hal/events";
import { nextEventSeq } from "@hal/db";
import { emitEvent, persistAndBroadcast } from "./eventPipeline.js";

type Publish = (channel: string, message: string) => Promise<number>;
type Broadcast = (sessionId: string, raw: string) => void;

async function emitAudioChunk(
  sessionId: string,
  dataBase64: string,
  redisPublish: Publish,
  broadcast: Broadcast
) {
  const seq = await nextEventSeq(sessionId);
  const event = AgentEventSchema.parse({
    v: 1,
    sessionId,
    seq,
    ts: new Date().toISOString(),
    type: "audio_chunk",
    payload: { format: "mp3" as const, dataBase64 },
  });
  await persistAndBroadcast(sessionId, event, redisPublish, broadcast);
}

/** Streams MP3 chunks as `audio_chunk` events when OpenAI TTS is configured; otherwise no-op. */
export async function streamAssistantTts(input: {
  sessionId: string;
  text: string;
  signal: AbortSignal;
  redisPublish: Publish;
  broadcast: Broadcast;
}) {
  const provider = process.env.VOICE_TTS_PROVIDER ?? "mock";
  if (!input.text.trim()) return;

  if (provider === "mock") {
    await emitEvent(
      input.sessionId,
      { type: "system", payload: { message: "tts_mock_skipped", level: "info" } },
      input.redisPublish,
      input.broadcast
    );
    return;
  }

  if (provider === "openai") {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return;
    const model = process.env.OPENAI_TTS_MODEL ?? "gpt-4o-mini-tts";
    const voice = process.env.OPENAI_TTS_VOICE ?? "alloy";
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        voice,
        input: input.text.slice(0, 4096),
        format: "mp3",
      }),
      signal: input.signal,
    });
    if (!res.ok || !res.body) {
      await emitEvent(
        input.sessionId,
        {
          type: "error",
          payload: { code: "tts_http", message: `openai tts failed: ${res.status}` },
        },
        input.redisPublish,
        input.broadcast
      );
      return;
    }

    const reader = res.body.getReader();
    const chunkSize = 24_000;
    let buffer = new Uint8Array(0);
    while (!input.signal.aborted) {
      const { done, value } = await reader.read();
      if (value) {
        const next = new Uint8Array(buffer.length + value.length);
        next.set(buffer);
        next.set(value, buffer.length);
        buffer = next;
      }
      while (buffer.length >= chunkSize) {
        const slice = buffer.slice(0, chunkSize);
        buffer = buffer.slice(chunkSize);
        await emitAudioChunk(input.sessionId, Buffer.from(slice).toString("base64"), input.redisPublish, input.broadcast);
      }
      if (done) break;
    }
    if (buffer.length > 0) {
      await emitAudioChunk(input.sessionId, Buffer.from(buffer).toString("base64"), input.redisPublish, input.broadcast);
    }
    const seq = await nextEventSeq(input.sessionId);
    const end = AgentEventSchema.parse({
      v: 1,
      sessionId: input.sessionId,
      seq,
      ts: new Date().toISOString(),
      type: "audio_end",
      payload: {},
    });
    await persistAndBroadcast(input.sessionId, end, input.redisPublish, input.broadcast);
  }
}
