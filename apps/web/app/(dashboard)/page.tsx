"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent } from "@hal/events";
import { safeParseAgentEvent } from "@hal/events";
import { Activity, TerminalSquare, Radio, Mic, MicOff, SquareSquare, Globe, Plus, Cpu, Layers, Command, Play, AlertCircle, PlayCircle, StopCircle, RefreshCw, Zap, LayoutDashboard, Folder, FileCode2, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "../../lib/utils";

type ChatMsg = { id: string; role: "user" | "assistant"; text: string };
type Tab = "dashboard" | "chat" | "browser" | "tasks" | "activity";
type BrowserPaneMode = "browser" | "files";
type RepoDirEntry = { name: string; path: string; type: "file" | "directory" };
type RepoListingResponse = {
  rootLabel: string;
  path: string;
  parentPath: string | null;
  entries: RepoDirEntry[];
};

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

  const clearEventStream = useCallback(() => {
    setEvents([]);
    setStreaming("");
  }, []);

  return {
    connected,
    events,
    streaming,
    sendChat,
    sendPing,
    sendAudioChunk,
    sendAudioStop,
    sendTtsCancel,
    clearEventStream,
  };
}

export default function DashboardPage() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [ptt, setPtt] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("dashboard");
  const [browserPaneMode, setBrowserPaneMode] = useState<BrowserPaneMode>("browser");
  const [repoRootLabel, setRepoRootLabel] = useState("Repository");
  const [repoPath, setRepoPath] = useState("");
  const [repoParentPath, setRepoParentPath] = useState<string | null>(null);
  const [repoEntries, setRepoEntries] = useState<RepoDirEntry[]>([]);
  const [repoLoading, setRepoLoading] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const chatEndRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat, gw.streaming]);

  const loadRepoDirectory = useCallback(async (nextPath: string) => {
    setRepoLoading(true);
    setRepoError(null);
    try {
      const res = await fetch(`/api/repo/files?path=${encodeURIComponent(nextPath)}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Failed to load repository files.");
      }
      const data = (await res.json()) as RepoListingResponse;
      setRepoRootLabel(data.rootLabel);
      setRepoPath(data.path);
      setRepoParentPath(data.parentPath);
      setRepoEntries(data.entries);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load repository files.";
      setRepoEntries([]);
      setRepoError(message);
    } finally {
      setRepoLoading(false);
    }
  }, []);

  useEffect(() => {
    if (browserPaneMode !== "files" || repoLoading || repoEntries.length > 0 || repoError) return;
    void loadRepoDirectory("");
  }, [browserPaneMode, loadRepoDirectory, repoEntries.length, repoLoading, repoError]);

  const createSession = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch(`${process.env.NEXT_PUBLIC_GATEWAY_HTTP ?? "http://localhost:3333"}/sessions`, {
      method: "POST",
      signal,
    });
    if (!res.ok) throw new Error("failed to create session");
    const data = (await res.json()) as { id: string };
    setSessionId(data.id);
    setChat([]);
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void createSession(ac.signal).catch(() => {
      /* aborted (Strict Mode remount) or network error */
    });
    return () => ac.abort();
  }, [createSession]);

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
    <div className="flex h-screen w-full bg-hal-bg text-hal-text overflow-hidden selection:bg-hal-accent/30">
      {/* Sidebar */}
      <aside className="w-16 border-r border-hal-line bg-hal-panel/50 flex flex-col items-center py-6 gap-8 z-10">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-hal-accent to-blue-600 flex items-center justify-center shadow-glass shadow-hal-accent/20">
          <Command className="w-5 h-5 text-white" />
        </div>
        <nav className="flex flex-col gap-4 w-full px-2">
          <SidebarIcon icon={LayoutDashboard} active={activeTab === "dashboard"} onClick={() => setActiveTab("dashboard")} />
          <SidebarIcon icon={TerminalSquare} active={activeTab === "chat"} onClick={() => setActiveTab("chat")} />
          <SidebarIcon icon={Globe} active={activeTab === "browser"} onClick={() => setActiveTab("browser")} />
          <SidebarIcon icon={Layers} active={activeTab === "tasks"} onClick={() => setActiveTab("tasks")} />
          <SidebarIcon icon={Activity} active={activeTab === "activity"} onClick={() => setActiveTab("activity")} />
        </nav>
      </aside>

      <main className="flex-1 flex flex-col h-full relative">
        {/* Top Header */}
        <header className="h-16 border-b border-hal-line bg-hal-bg/80 backdrop-blur-md flex items-center justify-between px-6 shrink-0 z-10 sticky top-0">
          <div className="flex items-center gap-4">
            <h1 className="text-sm font-semibold tracking-wide text-hal-text/90 uppercase">HAL Harness <span className="text-hal-muted font-normal normal-case ml-2">— Operator Console</span></h1>
            {sessionId && (
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-hal-panel border border-hal-line text-xs font-mono text-hal-muted">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse-slow"></span>
                {sessionId.slice(0, 8)}
              </div>
            )}
          </div>
          
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-hal-panel border border-hal-line text-xs font-medium">
              <Radio className={cn("w-3.5 h-3.5", gw.connected ? "text-emerald-400" : "text-rose-400")} />
              <span className={gw.connected ? "text-emerald-400" : "text-rose-400"}>
                {gw.connected ? "Connected" : "Disconnected"}
              </span>
            </div>
            <button
              onClick={gw.sendPing}
              className="p-1.5 rounded-md hover:bg-hal-panel text-hal-muted hover:text-hal-text transition-colors border border-transparent hover:border-hal-line"
              title="Ping WebSocket"
            >
              <Zap className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void createSession()}
              className="flex items-center gap-2 px-4 py-1.5 rounded-md bg-hal-text text-hal-bg hover:bg-white text-sm font-medium transition-all shadow-sm active:scale-95"
            >
              <Plus className="w-4 h-4" />
              New Session
            </button>
          </div>
        </header>

        {/* Dashboard Grid */}
        <div className="flex-1 overflow-hidden p-6 gap-6 flex flex-col lg:flex-row">
          
          {/* Chat Section */}
          <section className={cn(
            "flex flex-col h-full rounded-xl bg-hal-panel/40 border border-hal-line shadow-panel overflow-hidden relative transition-all duration-300",
            activeTab === "chat" ? "flex-1 max-w-3xl mx-auto" : 
            activeTab !== "dashboard" ? "w-[400px] shrink-0" : "flex-1 max-w-[600px]"
          )}>
            {/* Glass gradient overlay top */}
            <div className="absolute top-0 left-0 right-0 h-8 bg-gradient-to-b from-hal-panel/90 to-transparent z-10 pointer-events-none" />
            
            <div className="flex-1 overflow-y-auto p-5 space-y-6 scroll-smooth">
              {chat.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-hal-muted gap-3 opacity-60">
                  <TerminalSquare className="w-10 h-10" />
                  <p className="text-sm">Initiate a session to start chatting.</p>
                </div>
              ) : (
                chat.map((m) => (
                  <motion.div 
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    key={m.id} 
                    className={cn("flex flex-col gap-1.5", m.role === "user" ? "items-end" : "items-start")}
                  >
                    <div className="flex items-center gap-2 px-1">
                      {m.role === "assistant" && <Cpu className="w-3.5 h-3.5 text-hal-accent" />}
                      <span className={cn("text-[10px] font-medium tracking-wider uppercase", m.role === "user" ? "text-hal-muted" : "text-hal-accent")}>
                        {m.role}
                      </span>
                    </div>
                    <div className={cn(
                      "px-4 py-3 rounded-2xl max-w-[85%] text-[14px] leading-relaxed shadow-sm",
                      m.role === "user" 
                        ? "bg-hal-line/50 text-hal-text border border-hal-line/80 rounded-tr-sm" 
                        : "bg-hal-accent/10 text-hal-text border border-hal-accent/20 rounded-tl-sm backdrop-blur-sm"
                    )}>
                      {m.text}
                    </div>
                  </motion.div>
                ))
              )}
              {gw.streaming && chat[chat.length - 1]?.role !== "assistant" && (
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col gap-1.5 items-start">
                   <div className="flex items-center gap-2 px-1">
                      <Cpu className="w-3.5 h-3.5 text-hal-accent animate-pulse" />
                      <span className="text-[10px] font-medium tracking-wider uppercase text-hal-accent">assistant</span>
                   </div>
                   <div className="px-4 py-3 rounded-2xl max-w-[85%] text-[14px] leading-relaxed shadow-sm bg-hal-accent/5 text-hal-text border border-hal-accent/20 rounded-tl-sm backdrop-blur-sm">
                      {gw.streaming}
                      <span className="inline-block w-1.5 h-4 ml-1 align-middle bg-hal-accent animate-pulse" />
                   </div>
                </motion.div>
              )}
              <div ref={chatEndRef} className="h-2" />
            </div>

            {/* Input Area */}
            <div className="p-4 bg-hal-panel border-t border-hal-line shrink-0 z-20">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!sessionId || !input.trim()) return;
                  const text = input.trim();
                  setChat((c) => [...c, { id: crypto.randomUUID(), role: "user", text }]);
                  gw.sendChat(text);
                  setInput("");
                }}
                className="relative flex items-center bg-hal-bg border border-hal-line rounded-xl shadow-sm focus-within:border-hal-accent/50 focus-within:ring-1 focus-within:ring-hal-accent/30 transition-all"
              >
                <input
                  className="w-full bg-transparent text-sm px-4 py-3.5 focus:outline-none placeholder:text-hal-muted/70 disabled:opacity-50"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Message the agent..."
                  disabled={!sessionId || !gw.connected}
                />
                
                <div className="absolute right-2 flex items-center gap-1">
                  <button
                    type="submit"
                    disabled={!sessionId || !gw.connected || !input.trim()}
                    className="p-2 rounded-lg bg-hal-text text-hal-bg disabled:bg-hal-line disabled:text-hal-muted disabled:cursor-not-allowed hover:scale-105 transition-transform"
                  >
                    <Play className="w-4 h-4 fill-current" />
                  </button>
                </div>
              </form>

              {/* Voice Controls */}
              <div className="flex items-center justify-between mt-3 px-1">
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={cn(
                      "flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all border",
                      ptt 
                        ? "bg-rose-500/20 text-rose-300 border-rose-500/50 shadow-[0_0_15px_rgba(244,63,94,0.2)]" 
                        : "bg-hal-bg border-hal-line text-hal-muted hover:text-hal-text hover:bg-hal-line/50"
                    )}
                    disabled={!sessionId || !gw.connected}
                    onPointerDown={() => void startPtt()}
                    onPointerUp={() => void stopPtt()}
                    onPointerLeave={() => {
                      if (ptt) void stopPtt();
                    }}
                  >
                    {ptt ? <Mic className="w-3.5 h-3.5 animate-pulse" /> : <MicOff className="w-3.5 h-3.5" />}
                    {ptt ? "Recording..." : "Hold to Talk"}
                  </button>
                  <button
                    type="button"
                    className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-hal-bg border border-hal-line text-hal-muted hover:text-hal-text hover:bg-hal-line/50 text-xs font-medium transition-all disabled:opacity-50"
                    onClick={gw.sendTtsCancel}
                    disabled={!sessionId || !gw.connected}
                  >
                    <StopCircle className="w-3.5 h-3.5" />
                    Interrupt TTS
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Right Column: Browser & Telemetry */}
          {activeTab !== "chat" && (
            <section className="flex flex-col flex-1 h-full gap-6 transition-all duration-300">
              
              {/* Live Browser Grid Item */}
              {(activeTab === "dashboard" || activeTab === "browser") && (
                <div className={cn(
                  "flex flex-col rounded-xl bg-hal-panel/40 border border-hal-line shadow-panel overflow-hidden",
                  activeTab === "browser" ? "flex-1 min-h-0" : "flex-[0.6] min-h-0"
                )}>
                  <div className="h-10 border-b border-hal-line bg-hal-panel/80 flex items-center px-4 justify-between shrink-0">
                    <div className="flex items-center gap-2">
                      {browserPaneMode === "browser" ? (
                        <Globe className="w-4 h-4 text-hal-muted" />
                      ) : (
                        <Folder className="w-4 h-4 text-hal-muted" />
                      )}
                      <h2 className="text-xs font-semibold text-hal-text/90">
                        {browserPaneMode === "browser" ? "Browser View" : "Repo Files"}
                      </h2>
                    </div>
                    <div className="flex items-center gap-1 rounded-md border border-hal-line bg-hal-bg/60 p-0.5">
                      <button
                        type="button"
                        onClick={() => setBrowserPaneMode("browser")}
                        className={cn(
                          "px-2 py-1 rounded text-[10px] font-semibold tracking-wide uppercase transition-colors",
                          browserPaneMode === "browser" ? "bg-hal-accent/20 text-hal-accent" : "text-hal-muted hover:text-hal-text"
                        )}
                      >
                        Browser
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBrowserPaneMode("files");
                          if (repoEntries.length === 0 && !repoLoading) {
                            void loadRepoDirectory(repoPath);
                          }
                        }}
                        className={cn(
                          "px-2 py-1 rounded text-[10px] font-semibold tracking-wide uppercase transition-colors",
                          browserPaneMode === "files" ? "bg-hal-accent/20 text-hal-accent" : "text-hal-muted hover:text-hal-text"
                        )}
                      >
                        Files
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 bg-[#050505] relative overflow-auto p-4 custom-scrollbar">
                    {browserPaneMode === "browser" ? (
                      gw.events.filter((e) => e.type === "browser_frame").length === 0 ? (
                        <div className="absolute inset-0 flex items-center justify-center text-hal-muted/50 text-xs flex-col gap-2">
                          <SquareSquare className="w-8 h-8 opacity-50" />
                          <span>No active browser session</span>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-4">
                          {gw.events
                            .filter((e) => e.type === "browser_frame")
                            .slice(-3)
                            .map((e, idx, arr) => (
                              <motion.div
                                key={`${e.seq}-${idx}`}
                                initial={{ opacity: 0, scale: 0.98 }}
                                animate={{ opacity: 1, scale: 1 }}
                                className={cn("rounded-lg border bg-hal-panel shadow-sm overflow-hidden", idx === arr.length - 1 ? "border-hal-accent/40 shadow-[0_0_15px_rgba(56,189,248,0.1)]" : "border-hal-line opacity-50")}
                              >
                                <div className="bg-hal-bg border-b border-hal-line px-3 py-1.5 flex items-center gap-2">
                                  <span className="text-[10px] text-hal-muted font-mono truncate">{e.payload.url}</span>
                                </div>
                                {e.payload.screenshotBase64 ? (
                                  <img
                                    alt="browser frame"
                                    className="w-full object-cover"
                                    src={`data:image/png;base64,${e.payload.screenshotBase64}`}
                                  />
                                ) : (
                                  <div className="p-8 flex items-center justify-center text-xs text-hal-muted">
                                    Frame parsed (No screenshot)
                                  </div>
                                )}
                              </motion.div>
                            ))}
                        </div>
                      )
                    ) : (
                      <div className="h-full flex flex-col">
                        <div className="flex items-center justify-between gap-3 pb-3 border-b border-hal-line/80">
                          <div className="min-w-0 flex items-center gap-2 text-xs">
                            <Folder className="w-3.5 h-3.5 text-hal-accent shrink-0" />
                            <span className="truncate text-hal-text/90">
                              {repoRootLabel}
                              {repoPath ? `/${repoPath}` : ""}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={repoLoading || repoParentPath === null}
                            onClick={() => {
                              if (repoParentPath !== null) {
                                void loadRepoDirectory(repoParentPath);
                              }
                            }}
                            className="px-2 py-1 rounded border border-hal-line bg-hal-panel/60 text-[10px] font-semibold uppercase tracking-wide text-hal-muted hover:text-hal-text disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <span className="inline-flex items-center gap-1">
                              <ChevronLeft className="w-3 h-3" />
                              Up
                            </span>
                          </button>
                        </div>
                        <div className="flex-1 overflow-auto pt-3">
                          {repoLoading ? (
                            <div className="h-full flex items-center justify-center text-hal-muted/60 text-xs">
                              Loading repository files...
                            </div>
                          ) : repoError ? (
                            <div className="h-full flex flex-col items-center justify-center text-xs text-hal-muted/70 gap-3">
                              <span>{repoError}</span>
                              <button
                                type="button"
                                onClick={() => void loadRepoDirectory(repoPath)}
                                className="px-2.5 py-1.5 rounded border border-hal-line bg-hal-panel/60 text-[10px] font-semibold uppercase tracking-wide text-hal-text"
                              >
                                Retry
                              </button>
                            </div>
                          ) : repoEntries.length === 0 ? (
                            <div className="h-full flex items-center justify-center text-hal-muted/60 text-xs">
                              No files found in this directory.
                            </div>
                          ) : (
                            <div className="flex flex-col gap-1">
                              {repoEntries.map((entry) =>
                                entry.type === "directory" ? (
                                  <button
                                    key={entry.path}
                                    type="button"
                                    onClick={() => void loadRepoDirectory(entry.path)}
                                    className="w-full px-2.5 py-2 rounded-md border border-hal-line/70 bg-hal-panel/50 text-left text-xs hover:border-hal-accent/40 hover:bg-hal-panel transition-colors"
                                  >
                                    <span className="flex items-center justify-between gap-3 min-w-0">
                                      <span className="flex items-center gap-2 min-w-0">
                                        <Folder className="w-3.5 h-3.5 text-hal-accent shrink-0" />
                                        <span className="truncate text-hal-text/90">{entry.name}</span>
                                      </span>
                                      <ChevronRight className="w-3.5 h-3.5 text-hal-muted shrink-0" />
                                    </span>
                                  </button>
                                ) : (
                                  <div
                                    key={entry.path}
                                    className="w-full px-2.5 py-2 rounded-md border border-hal-line/60 bg-hal-bg/50 text-xs"
                                  >
                                    <span className="flex items-center gap-2 min-w-0">
                                      <FileCode2 className="w-3.5 h-3.5 text-hal-muted shrink-0" />
                                      <span className="truncate text-hal-text/80">{entry.name}</span>
                                    </span>
                                  </div>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Bottom Row: Tasks & Activity Split */}
              {(activeTab === "dashboard" || activeTab === "activity" || activeTab === "tasks") && (
                <div className={cn(
                  "flex gap-6",
                  activeTab === "dashboard" ? "flex-[0.4] min-h-0" : "flex-1 min-h-0 flex-col lg:flex-row"
                )}>
                  
                  {/* Telemetry/Activity */}
                  {(activeTab === "dashboard" || activeTab === "activity") && (
                    <div className="flex-1 flex flex-col rounded-xl bg-hal-panel/40 border border-hal-line shadow-panel overflow-hidden">
                      <div className="h-10 border-b border-hal-line bg-hal-panel/80 flex items-center px-4 justify-between shrink-0">
                        <div className="flex items-center gap-2">
                          <Activity className="w-4 h-4 text-hal-muted" />
                          <h2 className="text-xs font-semibold text-hal-text/90">Event Stream</h2>
                        </div>
                        <button
                          type="button"
                          onClick={gw.clearEventStream}
                          className="p-1.5 rounded-md hover:bg-hal-bg text-hal-muted hover:text-hal-text transition-colors border border-transparent hover:border-hal-line"
                          title="Clear event stream"
                          aria-label="Clear event stream"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex-1 overflow-auto p-3 custom-scrollbar">
                        {gw.events.length === 0 ? (
                          <div className="h-full flex items-center justify-center text-xs text-hal-muted/50">Listening for telemetry...</div>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            <AnimatePresence initial={false}>
                              {gw.events.slice(-50).reverse().map((e, idx) => (
                                <motion.div 
                                  initial={{ opacity: 0, x: -10 }}
                                  animate={{ opacity: 1, x: 0 }}
                                  key={`${e.seq}-${idx}`} 
                                  className="bg-hal-bg/50 border border-hal-line/50 rounded-md p-2 flex flex-col gap-1"
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-mono font-medium text-hal-accent">#{e.seq} {e.type}</span>
                                  </div>
                                  <pre className="text-[10px] font-mono text-hal-muted whitespace-pre-wrap break-words overflow-hidden line-clamp-3 hover:line-clamp-none transition-all">
                                    {JSON.stringify(e.payload, null, 2)}
                                  </pre>
                                </motion.div>
                              ))}
                            </AnimatePresence>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Tasks */}
                  {(activeTab === "dashboard" || activeTab === "tasks") && (
                    <div className="flex-1 flex flex-col rounded-xl bg-hal-panel/40 border border-hal-line shadow-panel overflow-hidden">
                      <div className="h-10 border-b border-hal-line bg-hal-panel/80 flex items-center px-4 justify-between shrink-0">
                        <div className="flex items-center gap-2">
                          <Layers className="w-4 h-4 text-hal-muted" />
                          <h2 className="text-xs font-semibold text-hal-text/90">Tasks</h2>
                        </div>
                      </div>
                      <div className="flex-1 overflow-auto p-3 custom-scrollbar">
                        {gw.events.filter((e) => e.type === "task_update").length === 0 ? (
                          <div className="h-full flex items-center justify-center text-xs text-hal-muted/50">No task execution traces</div>
                        ) : (
                          <div className="flex flex-col gap-2">
                            {gw.events
                              .filter((e) => e.type === "task_update")
                              .slice(-15)
                              .reverse()
                              .map((e, idx) => (
                                <div key={`${e.seq}-${idx}`} className="flex items-start gap-3 p-2.5 rounded-lg border border-hal-line bg-hal-bg/50 relative overflow-hidden">
                                  <div className={cn(
                                    "w-1 absolute left-0 top-0 bottom-0", 
                                    e.payload.status === "completed" ? "bg-emerald-500" :
                                    e.payload.status === "failed" ? "bg-rose-500" : "bg-hal-accent"
                                  )} />
                                  <div className={cn(
                                    "mt-0.5 p-1 rounded-full",
                                    e.payload.status === "completed" ? "bg-emerald-500/20 text-emerald-400" :
                                    e.payload.status === "failed" ? "bg-rose-500/20 text-rose-400" : "bg-hal-accent/20 text-hal-accent"
                                  )}>
                                    {e.payload.status === "completed" ? <Activity className="w-3 h-3" /> :
                                     e.payload.status === "failed" ? <AlertCircle className="w-3 h-3" /> :
                                     <PlayCircle className="w-3 h-3" />}
                                  </div>
                                  <div className="flex flex-col gap-0.5 min-w-0">
                                    <span className="text-xs font-medium text-hal-text truncate">{e.payload.name}</span>
                                    <span className="text-[10px] text-hal-muted capitalize">{e.payload.status}</span>
                                  </div>
                                </div>
                              ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                </div>
              )}
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function SidebarIcon({ icon: Icon, active, onClick }: { icon: LucideIcon, active?: boolean, onClick?: () => void }) {
  return (
    <button onClick={onClick} className={cn(
      "w-12 h-12 rounded-xl flex items-center justify-center transition-all group relative",
      active ? "bg-hal-bg shadow-sm text-hal-text border border-hal-line/80" : "text-hal-muted hover:bg-hal-bg/50 hover:text-hal-text"
    )}>
      {active && <div className="absolute -left-2 top-1/2 -translate-y-1/2 w-1 h-6 rounded-r-md bg-hal-accent" />}
      <Icon className="w-5 h-5 transition-transform group-hover:scale-110" />
    </button>
  );
}
