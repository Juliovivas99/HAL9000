# HAL Agent Harness

A **pnpm monorepo** for a realtime, multimodal operator console: **Next.js dashboard**, **Node gateway** (WebSockets + HTTP), **BullMQ worker** with **Playwright**, and a **typed agent core** (OpenAI / Anthropic tool loops with streaming events). The design follows the “Emperor has no clothes” mental model: an LLM proposes tool use, your runtime executes it, results return to the model, repeat—extended with durable events, queues, voice hooks, and browser automation.

**Inspired by:** [The Emperor Has No Clothes: How to Code Claude Code in 200 Lines of Code](https://www.mihaileric.com/The-Emperor-Has-No-Clothes/) (tool loop + production layers around it).

---

## Table of contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Repository layout](#repository-layout)
4. [Prerequisites](#prerequisites)
5. [Quick start (local)](#quick-start-local)
6. [Environment variables](#environment-variables)
7. [HTTP API](#http-api)
8. [WebSocket protocol](#websocket-protocol)
9. [Agent, tools, and orchestration](#agent-tools-and-orchestration)
10. [Database and migrations](#database-and-migrations)
11. [Docker](#docker)
12. [Scripts reference](#scripts-reference)
13. [Testing and CI](#testing-and-ci)
14. [Security and production notes](#security-and-production-notes)
15. [Troubleshooting](#troubleshooting)
16. [Extension ideas](#extension-ideas)

---

## Features

| Area | What you get |
|------|----------------|
| **Dashboard** (`apps/web`) | Chat, streaming tokens, activity log, browser screenshot strip, task panel placeholders, session creation, hold-to-talk (records audio chunks; STT is mock unless you wire a provider). |
| **Gateway** (`apps/gateway`) | WebSocket hub with replay by `seq`, Redis pub/sub fan-out (`hal:session:{sessionId}`), agent runs, BullMQ enqueue for browser jobs, optional OpenAI TTS streaming as `audio_chunk` / `audio_end`. |
| **Worker** (`apps/worker`) | BullMQ consumer `hal-browser`; `BrowserSessionPool` (Playwright Chromium) for `goto`, clicks, fills, screenshots, text extract, etc. |
| **Agent core** (`packages/agent-core`) | Native streaming + tool calling for **OpenAI** and **Anthropic**; emits unified events consumed by the gateway. |
| **Events** (`packages/events`) | Versioned Zod schema for all UI/log/replay payloads. |
| **Persistence** (`packages/db`) | Postgres + Prisma: sessions, messages, append-only event log, tasks, browser sessions, recordings metadata, personas, prompt templates. |

---

## Architecture

High-level data flow:

```mermaid
flowchart LR
  subgraph browser [Browser_NextJS]
    UI[Dashboard_UI]
  end
  subgraph gateway [Gateway_Node]
    HTTP[HTTP_sessions_health]
    WS[WebSocket_ws]
    Agent[runAgentSession]
    Q[BullMQ_producer]
  end
  subgraph redis [Redis]
    Pub[PubSub_hal_session]
  end
  subgraph worker [Worker_Node]
    W[BullMQ_consumer]
    PW[Playwright_pool]
  end
  subgraph data [Postgres]
    DB[(Prisma)]
  end
  UI -->|WS_json| WS
  UI -->|POST_sessions| HTTP
  WS --> Agent
  Agent -->|tools_browser_*| Q
  Q --> W
  W --> PW
  W -->|job_result| Agent
  Agent -->|persist_emit| DB
  Agent --> Pub
  Pub --> WS
  WS -->|events| UI
  HTTP --> DB
```

- **Single event stream**: The same `AgentEvent` objects are written to Postgres, published on Redis, and sent to connected WebSocket clients (with **replay** on connect using `fromSeq`).
- **Browser isolation**: Worker keys sessions as `{sessionId}::{browserSessionId}` so multiple logical browser tabs can map to one agent session.

---

## Repository layout

| Path | Role |
|------|------|
| [`apps/web`](apps/web) | Next.js 15 App Router, Tailwind, client dashboard. |
| [`apps/gateway`](apps/gateway) | HTTP + `ws`; Prisma; Redis; BullMQ; imports `@hal/agent-core`, `@hal/db`, `@hal/events`. |
| [`apps/worker`](apps/worker) | BullMQ worker + Playwright runtime. |
| [`packages/events`](packages/events) | Zod `AgentEvent` schema and parsers. |
| [`packages/db`](packages/db) | Prisma schema, migrations, `prisma/seed.ts`, client helpers (`appendAgentEvent`, `replayEvents`, …). |
| [`packages/tools`](packages/tools) | Tool registry + OpenAI function JSON. |
| [`packages/browser-runtime`](packages/browser-runtime) | Headless Chromium pool and command model. |
| [`packages/agent-core`](packages/agent-core) | `runOpenAiAgentLoop`, `runAnthropicAgentLoop`, `runAgentSession`. |
| [`infra/docker`](infra/docker) | `docker-compose.yml` + Dockerfiles for gateway, worker, web. |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | Install, migrate, seed, build, test. |

---

## Prerequisites

- **Node.js** 22+ (CI uses 22).
- **pnpm** 9 (`packageManager` is pinned in root `package.json`; enable via `corepack enable`).
- **PostgreSQL** 16+ (Prisma datasource is `postgresql`; there is no SQLite schema in-repo).
- **Redis** 7+ (BullMQ + Redis pub/sub).
- For real LLM calls: **OpenAI** and/or **Anthropic** API keys.
- For browser integration tests locally: Playwright browsers (`pnpm exec playwright install` from a package that depends on `playwright`, or rely on the Playwright base image in Docker).

---

## Quick start (local)

### 1. Clone and install

```bash
git clone <your-remote> hal-agent-harness
cd hal-agent-harness
pnpm install
```

### 2. Environment

```bash
cp .env.example .env
```

Edit `.env`: set at minimum `DATABASE_URL`, `REDIS_URL`, and **one** of `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` if you want live model responses. For Anthropic, set `AGENT_DEFAULT_PROVIDER=anthropic` and optionally `AGENT_DEFAULT_MODEL_ANTHROPIC`.

The web app reads **`NEXT_PUBLIC_*`** variables at build time; for `pnpm dev`, set them in `.env` in the repo root or in `apps/web/.env.local`.

### 3. Start infrastructure

Example using the bundled Compose file for **only** Postgres + Redis:

```bash
docker compose -f infra/docker/docker-compose.yml up -d postgres redis
```

Wait until Postgres accepts connections (healthcheck is configured in CI; locally you can use `pg_isready` or retry `pnpm db:migrate`).

### 4. Prisma generate, migrate, seed

```bash
export DATABASE_URL="postgresql://hal:hal@localhost:5432/hal?schema=public"

pnpm db:generate
pnpm db:migrate
pnpm --filter @hal/db exec prisma db seed --schema=./prisma/schema.prisma
```

`db:migrate` runs **migrate dev** (creates/applies migrations in development). For production-like deploys use:

```bash
pnpm --filter @hal/db exec prisma migrate deploy --schema=./prisma/schema.prisma
```

### 5. Run all app processes

```bash
pnpm dev
```

This runs in parallel:

- **Web**: [http://localhost:3000](http://localhost:3000)
- **Gateway**: [http://localhost:3333](http://localhost:3333) (HTTP + `ws://localhost:3333/ws`)
- **Worker**: consumes `hal-browser` from Redis

In the UI: click **New session** (POST `/sessions`), then chat or use hold-to-talk. Ensure `NEXT_PUBLIC_GATEWAY_*` and `GATEWAY_TOKEN` / `NEXT_PUBLIC_GATEWAY_TOKEN` match.

---

## Environment variables

### Core

| Variable | Used by | Description |
|----------|---------|-------------|
| `DATABASE_URL` | Gateway, Prisma CLI, CI | Postgres connection string (**required**). |
| `REDIS_URL` | Gateway, Worker | Redis for BullMQ + pub/sub (**required**). |
| `GATEWAY_PORT` | Gateway | HTTP/WS listen port (default `3333`). |
| `GATEWAY_TOKEN` | Gateway | Shared secret; WebSocket clients must pass `token` query param matching this value. |
| `GATEWAY_PUBLIC_URL` | Optional | Documented for future links; not strictly required by current code paths. |

### LLM

| Variable | Description |
|----------|-------------|
| `OPENAI_API_KEY` | Required when `AGENT_DEFAULT_PROVIDER=openai` (or when using OpenAI TTS). |
| `ANTHROPIC_API_KEY` | Required when `AGENT_DEFAULT_PROVIDER=anthropic`. |
| `AGENT_DEFAULT_PROVIDER` | `openai` or `anthropic` (default `openai`). |
| `AGENT_DEFAULT_MODEL` | OpenAI model id (default `gpt-4o-mini`). |
| `AGENT_DEFAULT_MODEL_ANTHROPIC` | Anthropic model id (default `claude-3-5-sonnet-latest`). |

### Voice

| Variable | Description |
|----------|-------------|
| `VOICE_STT_PROVIDER` | `mock` (default) or extension point for Deepgram etc. Mock path uses `mockText` on `audio_stop` or a placeholder string. |
| `VOICE_TTS_PROVIDER` | `mock` (default) or `openai` for streaming TTS via OpenAI Speech API. |
| `OPENAI_TTS_MODEL` | e.g. `gpt-4o-mini-tts` (see OpenAI docs). |
| `OPENAI_TTS_VOICE` | e.g. `alloy` (used by gateway `voiceTts.ts`). |
| `DEEPGRAM_API_KEY` | Reserved for future streaming STT wiring. |
| `ELEVENLABS_API_KEY` | Reserved for future alternate TTS. |

### Next.js (browser)

These are **public** (embedded in the client bundle). Treat `NEXT_PUBLIC_GATEWAY_TOKEN` as **dev-only**.

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_GATEWAY_WS` | WebSocket URL, e.g. `ws://localhost:3333/ws`. |
| `NEXT_PUBLIC_GATEWAY_HTTP` | HTTP base for `POST /sessions`, e.g. `http://localhost:3333`. |
| `NEXT_PUBLIC_GATEWAY_TOKEN` | Must match `GATEWAY_TOKEN` for WebSocket auth. |

### Worker

| Variable | Description |
|----------|-------------|
| `BROWSER_POOL_MAX` | Optional cap on concurrent Playwright sessions in the pool (default `8`). |

---

## HTTP API

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/health` | JSON `{ ok: true }` liveness. |
| `OPTIONS` | `/sessions` | CORS preflight for browser clients. |
| `POST` | `/sessions` | Creates an `AgentSession`, upserts default `Persona` named `default`, returns `{ id: "<uuid>" }`. |

CORS: `Access-Control-Allow-Origin: *` is set on `/sessions` for local dev. **Tighten this** behind a reverse proxy in production.

---

## WebSocket protocol

Connect to:

`ws://<gateway-host>:<port>/ws?token=<GATEWAY_TOKEN>&sessionId=<uuid>&fromSeq=<n>`

- **`fromSeq`**: optional; server replays `AgentEventLog` rows with `seq >= fromSeq` after connect, then live events continue.

### Client → server (JSON messages)

| `type` | Payload | Behavior |
|--------|---------|----------|
| `chat` | `{ "text": "...", "templateName"?: "web_task" }` | Persists user message, emits `user_message`, runs `runAgentSession`, then optional TTS stream. |
| `audio_chunk` | `{ "format": "pcm16"|"mp3"|"opus", "dataBase64": "..." }` | Forwarded as `audio_chunk` events (visibility / future STT pipeline). |
| `audio_stop` | `{ "mockText"?: "..." }` | Emits `transcript_final`, then runs agent with transcribed text (mock STT unless extended). |
| `tts_cancel` | — | Aborts in-flight TTS for this session; emits a small `system` event. |
| `ping` | — | Emits `system` / pong-style acknowledgment. |

### Server → client

Messages are JSON objects validated as **`AgentEvent`** (`packages/events`): envelope fields `v`, `sessionId`, `seq`, `ts`, `type`, `payload`, optional `runId`.

Notable `type` values:

- `token_delta`, `assistant_message` — streaming UX.
- `user_message`, `transcript_final` — user-side text.
- `tool_call`, `tool_result` — tool transparency.
- `browser_frame` — URL + optional `screenshotBase64` for the dashboard strip.
- `metrics` — latency / model metadata.
- `audio_chunk`, `audio_end` — TTS streaming to the browser (client can play MP3 chunks).
- `error`, `system` — failures and operational messages.

Every event is **append-only** in `AgentEventLog` and **published** to Redis channel `hal:session:{sessionId}` so multiple gateway instances could share fan-out (worker currently returns job results to the gateway process via BullMQ, not via a second WS path).

---

## Agent, tools, and orchestration

- **Entrypoint**: `runAgentSession` in [`packages/agent-core`](packages/agent-core) picks OpenAI or Anthropic, runs the streaming multi-round tool loop, and calls your **`executeTool`** implementation (in the gateway: browser tools go to BullMQ; `web_search` is stubbed; `memory_append` writes to `Message` with role `scratchpad`).
- **Templates**: If the client sends `templateName` on `chat`, the gateway loads `PromptTemplate` by name and appends it to the system prompt (see seed `web_task`).
- **Personas**: `Persona` row `default` overrides the base system prompt when present.

**Built-in tools** (see [`packages/tools`](packages/tools)):

- `web_search` — stub results unless you replace the gateway executor.
- `memory_append` — persists a note on the session.
- `browser_goto`, `browser_click`, `browser_fill`, `browser_screenshot`, `browser_extract`, `browser_close` — executed in the worker via Playwright; screenshot-related tools also emit `browser_frame` events from the gateway.

---

## Database and migrations

- **Schema**: [`packages/db/prisma/schema.prisma`](packages/db/prisma/schema.prisma)
- **Migrations**: [`packages/db/prisma/migrations`](packages/db/prisma/migrations)
- **Seed**: [`packages/db/prisma/seed.ts`](packages/db/prisma/seed.ts) — default persona + `web_task` prompt template.

Important models:

- **`AgentSession`** — logical operator session.
- **`AgentEventLog`** — unique `(sessionId, seq)` append-only stream for replay.
- **`Message`** — chat + scratchpad rows (`role` is a string; includes `scratchpad` for memory tool).
- **`Task`, `BrowserSession`, `SessionRecording`, `PromptTemplate`, `Persona`** — scaffolding for queues, persistence, templates, and profiles.

---

## Docker

Full stack (Postgres, Redis, gateway, worker, web):

```bash
docker compose -f infra/docker/docker-compose.yml up --build
```

- **Build context** is the **repository root** (see `context: ../..` in the compose file relative to `infra/docker/`).
- **Web** image bakes `NEXT_PUBLIC_*` at build time via compose `args`; for remote gateways you must rebuild with the correct WS/HTTP URLs.
- **Worker** image uses **Playwright’s** official base (`mcr.microsoft.com/playwright`) so Chromium dependencies are present.

Gateway and web Node images use **frozen lockfile** installs (`pnpm-lock.yaml` must be committed).

---

## Scripts reference

| Script | Description |
|--------|-------------|
| `pnpm dev` | Parallel: web + gateway + worker. |
| `pnpm build` | Build all workspace packages that define `build`. |
| `pnpm test` | Run tests in all packages (see [Testing](#testing-and-ci)). |
| `pnpm lint` | ESLint across packages; Next uses `next lint` with plugin warnings possible. |
| `pnpm db:generate` | `prisma generate` for `@hal/db`. |
| `pnpm db:migrate` | `prisma migrate dev` (local dev). |
| `pnpm db:push` | `prisma db push` (prototyping; prefer migrations for anything shared). |

---

## Testing and CI

- **Unit tests**: Vitest in `packages/events`, `packages/agent-core` (mocked OpenAI stream), `packages/db` (pass-through with no tests), `apps/worker` (Playwright integration test **skipped** when `CI=true` or `SKIP_BROWSER_INTEGRATION=1`).
- **CI**: GitHub Actions runs Postgres + Redis services, `prisma migrate deploy`, `prisma db seed`, `pnpm -r build`, `pnpm -r test`.

To run browser integration locally (slow, needs network for `example.com`):

```bash
SKIP_BROWSER_INTEGRATION=0 pnpm --filter @hal/worker test
```

---

## Security and production notes

1. **`GATEWAY_TOKEN` / `NEXT_PUBLIC_GATEWAY_TOKEN`** — This is a **single shared secret** suitable only for local or trusted single-operator setups. Replace with proper auth (JWT, mTLS, or session cookies + same-origin WS).
2. **CORS** — Currently permissive on `/sessions`. Lock down origins.
3. **Secrets** — Never commit `.env`. The UI must not log raw events containing sensitive tool payloads if you add tools that return secrets.
4. **Browser automation** — The model can drive real browsers; add approval gates, domain allowlists, and rate limits before exposing to untrusted users.
5. **Next.js build** — `eslint.ignoreDuringBuilds: true` in `apps/web/next.config.ts` avoids blocking production builds on ESLint flat-config migration; run `pnpm lint` in CI regardless.

---

## Troubleshooting

| Symptom | Likely cause | What to try |
|---------|----------------|-------------|
| WebSocket closes immediately | Wrong `token` or missing `sessionId`. | Match `GATEWAY_TOKEN` and URL params to `.env`. |
| `POST /sessions` fails | Postgres down or `DATABASE_URL` wrong. | Check `docker compose ps`, connection string, run migrations. |
| Chat hangs / no tokens | Missing API key or invalid model name. | Check gateway logs; verify `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`. |
| Browser tools timeout | Worker not running or Redis unreachable. | Run `pnpm dev:worker`; verify `REDIS_URL`. |
| Prisma errors on generate | Wrong cwd / schema path. | Use documented `pnpm db:generate` from repo root. |
| Docker build fails on `frozen-lockfile` | Missing or outdated `pnpm-lock.yaml`. | Run `pnpm install` locally and commit the lockfile. |

Enable verbose gateway logs:

```bash
LOG_LEVEL=debug pnpm dev:gateway
```

---

## Extension ideas

- Wire **Deepgram** (or Whisper server) on `audio_chunk` / `audio_stop` for real STT.
- Add **ElevenLabs** or other TTS beside OpenAI in `apps/gateway/src/voiceTts.ts`.
- Emit **`task_update`** events from worker/gateway when BullMQ job state changes (schema already supports it).
- **Vision**: attach screenshot bytes to multimodal model calls as a dedicated tool.
- **Wake word** — always-on mic path with privacy UX (not implemented).
- **Multi-tenant auth** — map `sessionId` to user id and enforce row-level security in Postgres.

---

## License

Private / unlicensed by default (`"private": true` in root `package.json`). Add a `LICENSE` file when you open-source or distribute.
