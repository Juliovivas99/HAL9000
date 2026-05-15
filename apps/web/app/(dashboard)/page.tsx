"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent } from "@hal/events";
import { safeParseAgentEvent } from "@hal/events";

type ChatMsg = { id: string; role: "user" | "assistant"; text: string };

function useGateway(sessionId: string | null) {
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [streaming, setStreaming] = useState("");

  const url = useMemo(() => {
    const base = process.env.NEXT_PUBLIC_GATEWAY_WS ?? "ws://localhost:3333/ws";
    const token = process.env.NEXT_PUBLIC_GATEWAY_TOKEN ?? "dev-token";
    if (!sessionId) return null;
    const u = new URL(base);
    u.searchParams.set("token", token);
    u.searchParams.set("sessionId", sessionId);
    u.searchParams.set("fromSeq", "0");
    return u.toString();
  }, [sessionId]);

  useEffect(() => {
    if (!url) return;
    const ws = new WebSocket(url);
    wsRef.current = ws;
    ws.onopen = () => setConnected(true);
    ws.onclose = () => setConnected(false);
    ws.onmessage = (m) => {
      const raw = String(m.data);
      try {
        const parsed = safeParseAgentEvent(JSON.parse(raw));
        if (!parsed.success) return;
        const evt = parsed.data;
        setEvents((prev) => [...prev, evt].slice(-500));
        if (evt.type === "token_delta") {
          setStreaming((s) => s + evt.payload.text);
        }
        if (evt.type === "assistant_message" || evt.type === "tool_call") {
          setStreaming("");
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [url]);

  const sendChat = useCallback((text: string) => {
    wsRef.current?.send(JSON.stringify({ type: "chat", text }));
  }, []);

  const sendPing = useCallback(() => {
    wsRef.current?.send(JSON.stringify({ type: "ping" }));
  }, []);

  const sendAudioChunk = useCallback((format: "pcm16", dataBase64: string) => {
    wsRef.current?.send(JSON.stringify({ type: "audio_chunk", format, dataBase64 }));
  }, []);

  const sendAudioStop = useCallback((mockText?: string) => {
    wsRef.current?.send(JSON.stringify({ type: "audio_stop", mockText }));
  }, []);

  const sendTtsCancel = useCallback(() => {
    wsRef.current?.send(JSON.stringify({ type: "tts_cancel" }));
  }, []);

  return { connected, events, streaming, sendChat, sendPing, sendAudioChunk, sendAudioStop, sendTtsCancel };
}

export default function DashboardPage() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [ptt, setPtt] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const gw = useGateway(sessionId);

  useEffect(() => {
    const evs = gw.events;
    if (!evs.length) return;
    const e = evs[evs.length - 1]!;
    if (e.type !== "transcript_final") return;
    setChat((c) => {
      if (c.some((m) => m.role === "user" && m.text === e.payload.text)) return c;
      return [...c, { id: crypto.randomUUID(), role: "user", text: e.payload.text }];
    });
  }, [gw.events]);

  useEffect(() => {
    let buf = "";
    for (const e of gw.events) {
      if (e.type === "token_delta") buf += e.payload.text;
      if (e.type === "assistant_message") buf = e.payload.text;
    }
    if (!buf && !gw.streaming) return;
    const text = gw.streaming || buf;
    setChat((c) => {
      const last = c[c.length - 1];
      if (last?.role === "assistant") {
        const copy = [...c];
        copy[copy.length - 1] = { ...last, text };
        return copy;
      }
      return [...c, { id: crypto.randomUUID(), role: "assistant", text }];
    });
  }, [gw.events, gw.streaming]);

  async function createSession() {
    const res = await fetch(`${process.env.NEXT_PUBLIC_GATEWAY_HTTP ?? "http://localhost:3333"}/sessions`, {
      method: "POST",
    });
    if (!res.ok) throw new Error("failed to create session");
    const data = (await res.json()) as { id: string };
    setSessionId(data.id);
    setChat([]);
  }

  async function startPtt() {
    setPtt(true);
    chunksRef.current = [];
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mr = new MediaRecorder(stream);
    mediaRecorderRef.current = mr;
    mr.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    mr.start(250);
  }

  async function stopPtt() {
    setPtt(false);
    const mr = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (!mr) return;
    await new Promise<void>((resolve) => {
      mr.onstop = () => resolve();
      mr.stop();
    });
    mr.stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(chunksRef.current, { type: "audio/webm" });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]!);
    const dataBase64 = btoa(binary);
    gw.sendAudioChunk("pcm16", dataBase64);
    gw.sendAudioStop();
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-[1400px] flex-col gap-4 p-6">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-hal-line pb-4">
        <div>
          <div className="text-xs text-hal-muted">HAL Agent Harness</div>
          <h1 className="text-2xl font-semibold tracking-tight">Realtime operator console</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="rounded-md bg-hal-accent/20 px-3 py-2 text-sm font-medium text-hal-accent ring-1 ring-hal-accent/40 hover:bg-hal-accent/30"
            onClick={createSession}
            type="button"
          >
            New session
          </button>
          <div className="rounded-md bg-hal-panel px-3 py-2 text-sm ring-1 ring-hal-line">
            WS:{" "}
            <span className={gw.connected ? "text-emerald-300" : "text-rose-300"}>
              {gw.connected ? "connected" : "disconnected"}
            </span>
          </div>
          <button className="rounded-md bg-hal-panel px-3 py-2 text-sm ring-1 ring-hal-line" onClick={gw.sendPing} type="button">
            Ping
          </button>
        </div>
      </header>

      <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
        <section className="lg:col-span-5 flex min-h-[520px] flex-col gap-3 rounded-lg bg-hal-panel p-4 ring-1 ring-hal-line">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-hal-muted">Chat</h2>
            <span className="text-xs text-hal-muted">{sessionId ? sessionId.slice(0, 8) : "no session"}</span>
          </div>
          <div className="flex-1 space-y-3 overflow-auto rounded-md bg-hal-bg/40 p-3 ring-1 ring-hal-line/60">
            {chat.length === 0 ? (
              <div className="text-sm text-hal-muted">Create a session, then send a message.</div>
            ) : (
              chat.map((m) => (
                <div key={m.id} className={m.role === "user" ? "text-hal-text" : "text-hal-accent"}>
                  <div className="text-[10px] uppercase tracking-wide text-hal-muted">{m.role}</div>
                  <div className="whitespace-pre-wrap text-sm">{m.text}</div>
                </div>
              ))
            )}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!sessionId || !input.trim()) return;
              const text = input.trim();
              setChat((c) => [...c, { id: crypto.randomUUID(), role: "user", text }]);
              gw.sendChat(text);
              setInput("");
            }}
          >
            <input
              className="flex-1 rounded-md bg-hal-bg px-3 py-2 text-sm ring-1 ring-hal-line focus:outline-none focus:ring-2 focus:ring-hal-accent/40"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Message the agent…"
              disabled={!sessionId || !gw.connected}
            />
            <button
              className="rounded-md bg-hal-accent/20 px-4 py-2 text-sm font-semibold text-hal-accent ring-1 ring-hal-accent/40 disabled:opacity-40"
              disabled={!sessionId || !gw.connected}
              type="submit"
            >
              Send
            </button>
          </form>

          <div className="rounded-md bg-hal-bg/40 p-3 ring-1 ring-hal-line/60">
            <div className="mb-2 text-xs font-semibold text-hal-muted">Voice (hold-to-talk)</div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="rounded-md bg-rose-500/20 px-3 py-2 text-sm font-semibold text-rose-200 ring-1 ring-rose-400/40"
                disabled={!sessionId || !gw.connected || ptt}
                onPointerDown={() => void startPtt()}
              >
                Hold to talk
              </button>
              <button
                type="button"
                className="rounded-md bg-hal-panel px-3 py-2 text-sm ring-1 ring-hal-line"
                disabled={!sessionId || !gw.connected || !ptt}
                onPointerUp={() => void stopPtt()}
                onPointerLeave={() => {
                  if (ptt) void stopPtt();
                }}
              >
                Release
              </button>
              <button
                type="button"
                className="rounded-md bg-hal-panel px-3 py-2 text-sm ring-1 ring-hal-line"
                onClick={gw.sendTtsCancel}
              >
                Interrupt TTS
              </button>
            </div>
            <div className="mt-2 text-xs text-hal-muted">
              Audio is forwarded as chunks for visibility; STT defaults to mock unless configured on the gateway.
            </div>
          </div>
        </section>

        <section className="lg:col-span-4 flex min-h-[520px] flex-col gap-3 rounded-lg bg-hal-panel p-4 ring-1 ring-hal-line">
          <h2 className="text-sm font-semibold text-hal-muted">Agent activity</h2>
          <div className="flex-1 overflow-auto rounded-md bg-hal-bg/40 p-2 text-xs ring-1 ring-hal-line/60">
            {gw.events.length === 0 ? (
              <div className="text-hal-muted">Waiting for events…</div>
            ) : (
              gw.events
                .slice()
                .reverse()
                .map((e, idx) => (
                  <div key={`${e.seq}-${idx}`} className="border-b border-hal-line/40 py-2 font-mono text-[11px]">
                    <div className="text-hal-muted">
                      #{e.seq} · {e.type}
                    </div>
                    <pre className="mt-1 whitespace-pre-wrap break-words text-hal-text/90">
                      {JSON.stringify(e.payload, null, 0).slice(0, 1200)}
                    </pre>
                  </div>
                ))
            )}
          </div>
        </section>

        <section className="lg:col-span-3 flex min-h-[520px] flex-col gap-3 rounded-lg bg-hal-panel p-4 ring-1 ring-hal-line">
          <h2 className="text-sm font-semibold text-hal-muted">Live browser</h2>
          <div className="flex-1 space-y-3 overflow-auto">
            {gw.events
              .filter((e) => e.type === "browser_frame")
              .slice(-6)
              .reverse()
              .map((e, idx) => (
                <div key={`${e.seq}-${idx}`} className="rounded-md bg-hal-bg/40 p-2 ring-1 ring-hal-line/60">
                  <div className="text-[11px] text-hal-muted">{e.payload.url}</div>
                  {e.payload.screenshotBase64 ? (
                    <img
                      alt="browser"
                      className="mt-2 w-full rounded-md ring-1 ring-hal-line"
                      src={`data:image/png;base64,${e.payload.screenshotBase64}`}
                    />
                  ) : (
                    <div className="mt-2 text-xs text-hal-muted">No screenshot in this frame.</div>
                  )}
                </div>
              ))}
            {gw.events.filter((e) => e.type === "browser_frame").length === 0 ? (
              <div className="text-sm text-hal-muted">No browser frames yet.</div>
            ) : null}
          </div>

          <div>
            <h3 className="mb-2 text-xs font-semibold text-hal-muted">Tasks</h3>
            <div className="space-y-2 text-xs">
              {gw.events
                .filter((e) => e.type === "task_update")
                .slice(-8)
                .reverse()
                .map((e, idx) => (
                  <div key={`${e.seq}-${idx}`} className="rounded-md bg-hal-bg/40 p-2 ring-1 ring-hal-line/60">
                    <div className="font-semibold">{e.payload.name}</div>
                    <div className="text-hal-muted">{e.payload.status}</div>
                  </div>
                ))}
              {gw.events.filter((e) => e.type === "task_update").length === 0 ? (
                <div className="text-hal-muted">No task updates yet.</div>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
